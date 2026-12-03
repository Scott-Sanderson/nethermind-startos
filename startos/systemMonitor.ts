import { readdir, readFile } from 'node:fs/promises'
import { availableParallelism, loadavg } from 'node:os'
import { join } from 'node:path'

const MiB = 1024 ** 2
const GiB = 1024 ** 3

export type ThermalMode = 'auto' | 'quiet' | 'off'
export type ThrottleLevel = 0 | 1 | 2

export type SensorCategory = 'cpu' | 'nvme' | 'other'

export type ThermalSensor = {
  chip: string
  label: string
  category: SensorCategory
  tempC: number
}

export type ThermalReading = {
  cpuC: number | null
  nvmeC: number | null
  maxC: number | null
  hottestLabel: string | null
  sensors: ThermalSensor[]
}

export type PsiMetric = {
  someAvg10: number
  someAvg60: number
  fullAvg10: number
  fullAvg60: number
}

export type SystemResourceSnapshot = {
  cpuUsedPct: number | null
  cpuIowaitPct: number | null
  load1m: number
  load5m: number
  cpuCount: number
  memTotalBytes: number | null
  memAvailableBytes: number | null
  memUsedPct: number | null
  nethermindRssBytes: number | null
  cpuPsi: PsiMetric | null
  memPsi: PsiMetric | null
  ioPsi: PsiMetric | null
  sustainedHighCpu: boolean
}

export type ThrottlePlan = {
  level: ThrottleLevel
  allowedCores: number
  totalCores: number
  cpuList: string
  ioClass: 2 | 3
  ioPriority: number | null
}

export type ThermalAssessment = {
  reading: ThermalReading
  mode: ThermalMode
  level: ThrottleLevel
  plan: ThrottlePlan
  critical: boolean
  warmWarning: boolean
  hotSource: 'cpu' | 'nvme' | 'sensor' | null
  shouldNotifyCritical: boolean
  levelChanged: boolean
  needsApply: boolean
}

const CPU_CHIP_RE =
  /^(?:k10temp|k8temp|coretemp|zenpower|fam15h_power|cpu_thermal|soc_thermal|x86_pkg_temp|acpitz|bcm2835_thermal|scpi_sensors|rockchip_thermal|armada_thermal|dell_smm|thinkpad|asus|nct\d+|it87\d*)/i
const CPU_LABEL_RE = /^(?:Tdie|Tctl|Tccd\d*|Package id \d+|Core \d+|CPU)/i
const NVME_CHIP_RE = /^(?:nvme|drivetemp|satatemp)/i
const THERMAL_ZONE_CPU_RE =
  /(?:x86_pkg_temp|cpu[-_]?thermal|soc[-_]?thermal|acpitz|tcpu|coretemp|k10temp|bcm2835)/i

// Thermal thresholds (°C) with hysteresis to prevent rapid throttle flapping.
export const THERMAL_THRESHOLDS = {
  auto: {
    l1CpuEnter: 80,
    l1CpuExit: 72,
    l1NvmeEnter: 68,
    l1NvmeExit: 60,
    l2CpuEnter: 88,
    l2CpuExit: 80,
    l2NvmeEnter: 74,
    l2NvmeExit: 66,
  },
  quiet: {
    l2CpuEnter: 82,
    l2CpuExit: 74,
    l2NvmeEnter: 70,
    l2NvmeExit: 62,
  },
  criticalCpuEnter: 95,
  criticalCpuImmediate: 98,
  criticalCpuExit: 88,
  criticalNvmeEnter: 80,
  criticalNvmeImmediate: 83,
  criticalNvmeExit: 74,
  warnOffCpu: 85,
  warnOffNvme: 72,
  minHoldMs: 60_000,
  reapplyMs: 60_000,
  notifyCooldownMs: 2 * 60 * 60_000,
} as const

// System resource pressure thresholds.
export const RESOURCE_THRESHOLDS = {
  highCpuPct: 90,
  highIowaitPct: 35,
  highIoPsiAvg60: 25,
  highMemUsedPct: 88,
  lowMemAvailableBytes: 2 * GiB,
  criticalMemUsedPct: 95,
  criticalMemAvailableBytes: 768 * MiB,
  criticalMemPsiFullAvg60: 25,
  highMemPsiSomeAvg60: 15,
} as const

async function readTrimmed(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch {
    return null
  }
}

function parseMillidegreesC(raw: string | null): number | null {
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  const c = n / 1000
  // Filter out disconnected/bogus sensor readings.
  if (c < -20 || c > 130) return null
  return Math.round(c * 10) / 10
}

function classifySensor(chip: string, label: string): SensorCategory {
  if (NVME_CHIP_RE.test(chip)) return 'nvme'
  if (CPU_CHIP_RE.test(chip) || CPU_LABEL_RE.test(label)) return 'cpu'
  return 'other'
}

/**
 * Read host hardware temperature sensors from Linux sysfs (`/sys/class/hwmon`
 * with fallback to `/sys/class/thermal/thermal_zone*`). Pure file reads —
 * zero subprocess overhead.
 */
export async function readThermalSensors(
  hwmonRoot = '/sys/class/hwmon',
  thermalRoot = '/sys/class/thermal',
): Promise<ThermalReading> {
  const sensors: ThermalSensor[] = []
  let cpuC: number | null = null
  let nvmeC: number | null = null

  try {
    const entries = await readdir(hwmonRoot)
    const hwmonDirs = entries.filter((e) => e.startsWith('hwmon')).sort()

    for (const dir of hwmonDirs) {
      const base = join(hwmonRoot, dir)
      const chip = (await readTrimmed(join(base, 'name'))) ?? dir
      let files: string[]
      try {
        files = await readdir(base)
      } catch {
        continue
      }
      const tempInputs = files
        .filter((f) => /^temp\d+_input$/.test(f))
        .sort((a, b) => Number(a.slice(4, -6)) - Number(b.slice(4, -6)))

      // Track best representative reading per chip so e.g. NVMe Composite
      // or AMD Tdie/Tctl is preferred over secondary controller sensors.
      const chipReadings: ThermalSensor[] = []
      for (const file of tempInputs) {
        const idx = file.slice(4, -6)
        const tempC = parseMillidegreesC(await readTrimmed(join(base, file)))
        if (tempC === null) continue
        const label =
          (await readTrimmed(join(base, `temp${idx}_label`))) ?? `temp${idx}`
        const category = classifySensor(chip, label)
        const sensor: ThermalSensor = { chip, label, category, tempC }
        sensors.push(sensor)
        chipReadings.push(sensor)
      }

      if (chipReadings.length === 0) continue

      const nvmeEntries = chipReadings.filter((s) => s.category === 'nvme')
      if (nvmeEntries.length > 0) {
        const composite =
          nvmeEntries.find((s) => /^composite$/i.test(s.label)) ??
          nvmeEntries[0]
        nvmeC =
          nvmeC === null ? composite.tempC : Math.max(nvmeC, composite.tempC)
      }

      const cpuEntries = chipReadings.filter((s) => s.category === 'cpu')
      if (cpuEntries.length > 0) {
        const preferred =
          cpuEntries.find((s) => /^tdie$/i.test(s.label)) ??
          cpuEntries.find((s) => /^package id 0$/i.test(s.label)) ??
          cpuEntries.find((s) => /^tctl$/i.test(s.label))
        const chipCpu = preferred
          ? preferred.tempC
          : Math.max(...cpuEntries.map((s) => s.tempC))
        cpuC = cpuC === null ? chipCpu : Math.max(cpuC, chipCpu)
      }
    }
  } catch {
    // /sys/class/hwmon may not exist on VMs or minimal kernels.
  }

  // Fallback to thermal_zone* if hwmon had no CPU sensors (common on ARM SBCs / some Intel boxes).
  if (cpuC === null) {
    try {
      const entries = await readdir(thermalRoot)
      const zones = entries.filter((e) => e.startsWith('thermal_zone')).sort()
      for (const zone of zones) {
        const base = join(thermalRoot, zone)
        const tempC = parseMillidegreesC(await readTrimmed(join(base, 'temp')))
        if (tempC === null) continue
        const type = (await readTrimmed(join(base, 'type'))) ?? zone
        const category: SensorCategory = THERMAL_ZONE_CPU_RE.test(type)
          ? 'cpu'
          : 'other'
        sensors.push({ chip: zone, label: type, category, tempC })
        if (category === 'cpu') {
          cpuC = cpuC === null ? tempC : Math.max(cpuC, tempC)
        }
      }
    } catch {
      // /sys/class/thermal unavailable.
    }
  }

  let maxC: number | null = null
  let hottestLabel: string | null = null
  for (const s of sensors) {
    if (maxC === null || s.tempC > maxC) {
      maxC = s.tempC
      hottestLabel = s.label ? `${s.chip} (${s.label})` : s.chip
    }
  }

  return { cpuC, nvmeC, maxC, hottestLabel, sensors }
}

/**
 * Parse Linux CPU range strings such as `0-7` or `0-3,8-11` into sorted IDs.
 */
export function parseCpuList(spec: string): number[] {
  const cpus: number[] = []
  for (const part of spec.trim().split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const range = /^(\d+)-(\d+)$/.exec(trimmed)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        end >= start &&
        end - start < 1024
      ) {
        for (let i = start; i <= end; i++) cpus.push(i)
      }
    } else if (/^\d+$/.test(trimmed)) {
      cpus.push(Number(trimmed))
    }
  }
  return [...new Set(cpus)].sort((a, b) => a - b)
}

/**
 * Format sorted CPU IDs into a compact `taskset -c` range list (e.g. `0-3`).
 */
export function formatCpuList(cpus: readonly number[]): string {
  if (cpus.length === 0) return '0'
  const sorted = [...new Set(cpus)].sort((a, b) => a - b)
  const ranges: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i]
    } else {
      ranges.push(start === prev ? String(start) : `${start}-${prev}`)
      start = prev = sorted[i]
    }
  }
  ranges.push(start === prev ? String(start) : `${start}-${prev}`)
  return ranges.join(',')
}

export async function readOnlineCpus(
  onlinePath = '/sys/devices/system/cpu/online',
): Promise<number[]> {
  const raw = await readTrimmed(onlinePath)
  if (raw) {
    const parsed = parseCpuList(raw)
    if (parsed.length > 0) return parsed
  }
  const count = Math.max(1, availableParallelism())
  return Array.from({ length: count }, (_, i) => i)
}

/**
 * Compute startup `--Sync.MaxProcessingThreads` so multi-core StartOS boxes
 * leave headroom for the consensus client and OS during heavy initial sync.
 */
export function computeSyncThreads(cpuCount = availableParallelism()): number {
  const cores = Math.max(1, cpuCount)
  if (cores >= 8) return cores - 2
  if (cores >= 4) return cores - 1
  return cores
}

/**
 * Compute target CPU affinity and I/O priority for a given throttle level.
 * Note: we intentionally avoid `renice` because lowering nice back toward 0
 * fails with EPERM inside unprivileged StartOS LXC containers, whereas
 * `taskset -acp` and `ionice` (`-c 2`/`-c 3`) are 100% reversible in both
 * directions.
 */
export function computeThrottlePlan(
  level: ThrottleLevel,
  onlineCpus: readonly number[],
): ThrottlePlan {
  const cpus = onlineCpus.length > 0 ? onlineCpus : [0]
  const totalCores = cpus.length
  if (level === 0) {
    return {
      level: 0,
      allowedCores: totalCores,
      totalCores,
      cpuList: formatCpuList(cpus),
      ioClass: 2,
      ioPriority: 4,
    }
  }
  if (level === 1) {
    const allowedCores = Math.max(1, Math.floor(totalCores / 2))
    return {
      level: 1,
      allowedCores,
      totalCores,
      cpuList: formatCpuList(cpus.slice(0, allowedCores)),
      ioClass: 2,
      ioPriority: 7,
    }
  }
  const allowedCores = Math.max(1, Math.floor(totalCores / 4))
  return {
    level: 2,
    allowedCores,
    totalCores,
    cpuList: formatCpuList(cpus.slice(0, allowedCores)),
    ioClass: 3,
    ioPriority: null,
  }
}

/**
 * Build a POSIX shell command to apply CPU affinity (`taskset -acp`) and
 * I/O scheduling class (`ionice`) to all threads of the running
 * `/nethermind/nethermind` daemon without restarting it.
 */
export function buildThrottleShellCommand(plan: ThrottlePlan): string[] {
  const ioniceArgs =
    plan.ioClass === 3
      ? '-c 3'
      : `-c ${plan.ioClass} -n ${plan.ioPriority ?? 4}`
  const script = [
    'PID=""',
    'for p in /proc/[0-9]*; do',
    '  [ -r "$p/comm" ] && [ -r "$p/cmdline" ] || continue',
    '  [ "$(cat "$p/comm" 2>/dev/null)" = "nethermind" ] || continue',
    '  cmd=$(tr "\\000" " " < "$p/cmdline" 2>/dev/null)',
    '  case "$cmd" in',
    '    "/nethermind/nethermind"*"--config=mainnet"*) PID="${p#/proc/}"; break ;;',
    '  esac',
    'done',
    '[ -n "$PID" ] || exit 1',
    'TIDS=$(ls "/proc/$PID/task" 2>/dev/null)',
    `taskset -acp ${plan.cpuList} "$PID" >/dev/null`,
    `if [ -n "$TIDS" ]; then`,
    `  ionice ${ioniceArgs} -p $TIDS >/dev/null 2>&1 || true`,
    'fi',
  ].join('\n')
  return ['sh', '-c', script]
}

/**
 * Stateful thermal hysteresis controller. Decides whether to throttle
 * Nethermind (Level 0 / 1 / 2) and whether to raise a critical overheat alert,
 * while preventing rapid oscillation around threshold boundaries.
 */
export class ThermalController {
  private level: ThrottleLevel = 0
  private lastMode: ThermalMode | null = null
  private lastLevelChangeAt = 0
  private lastAppliedLevel: ThrottleLevel | null = null
  private lastAppliedAt = 0
  private critical = false
  private consecutiveL1 = 0
  private consecutiveL2 = 0
  private consecutiveCritical = 0
  private lastCriticalNotifyAt = 0

  get currentLevel(): ThrottleLevel {
    return this.level
  }

  get isCritical(): boolean {
    return this.critical
  }

  markApplied(level: ThrottleLevel, now = Date.now()): void {
    this.lastAppliedLevel = level
    this.lastAppliedAt = now
  }

  evaluate(
    reading: ThermalReading,
    mode: ThermalMode,
    onlineCpus: readonly number[],
    now = Date.now(),
  ): ThermalAssessment {
    const cpu = reading.cpuC
    const nvme = reading.nvmeC
    // If sensors exist but none matched CPU/NVMe categories, use maxC as CPU proxy.
    const effCpu = cpu !== null ? cpu : nvme === null ? reading.maxC : null

    const hotSource: ThermalAssessment['hotSource'] =
      nvme !== null &&
      (effCpu === null ||
        nvme - THERMAL_THRESHOLDS.auto.l1NvmeEnter >
          effCpu - THERMAL_THRESHOLDS.auto.l1CpuEnter)
        ? 'nvme'
        : cpu !== null
          ? 'cpu'
          : reading.maxC !== null
            ? 'sensor'
            : null

    // Critical overheat detection applies regardless of throttle mode.
    const immediateCrit =
      (effCpu !== null && effCpu >= THERMAL_THRESHOLDS.criticalCpuImmediate) ||
      (nvme !== null && nvme >= THERMAL_THRESHOLDS.criticalNvmeImmediate)
    const aboveCrit =
      (effCpu !== null && effCpu >= THERMAL_THRESHOLDS.criticalCpuEnter) ||
      (nvme !== null && nvme >= THERMAL_THRESHOLDS.criticalNvmeEnter)
    const belowCritExit =
      (effCpu === null || effCpu <= THERMAL_THRESHOLDS.criticalCpuExit) &&
      (nvme === null || nvme <= THERMAL_THRESHOLDS.criticalNvmeExit)

    if (immediateCrit) {
      this.consecutiveCritical = 2
      this.critical = true
    } else if (aboveCrit) {
      this.consecutiveCritical++
      if (this.consecutiveCritical >= 2) this.critical = true
    } else {
      this.consecutiveCritical = 0
      if (this.critical && belowCritExit) this.critical = false
    }

    const prevLevel = this.level
    const modeChanged = this.lastMode !== null && this.lastMode !== mode
    this.lastMode = mode
    const heldLongEnough =
      modeChanged ||
      this.lastLevelChangeAt === 0 ||
      now - this.lastLevelChangeAt >= THERMAL_THRESHOLDS.minHoldMs

    if (mode === 'off') {
      this.level = 0
      this.consecutiveL1 = 0
      this.consecutiveL2 = 0
    } else if (mode === 'quiet') {
      const aboveL2 =
        (effCpu !== null && effCpu >= THERMAL_THRESHOLDS.quiet.l2CpuEnter) ||
        (nvme !== null && nvme >= THERMAL_THRESHOLDS.quiet.l2NvmeEnter)
      const belowL2Exit =
        (effCpu === null || effCpu <= THERMAL_THRESHOLDS.quiet.l2CpuExit) &&
        (nvme === null || nvme <= THERMAL_THRESHOLDS.quiet.l2NvmeExit)

      if (aboveL2 || this.critical) {
        this.consecutiveL2++
        if (this.consecutiveL2 >= 2 || this.critical) this.level = 2
      } else {
        this.consecutiveL2 = 0
        if (this.level === 2 && belowL2Exit && heldLongEnough) {
          this.level = 1
        } else if (this.level === 0) {
          this.level = 1
        }
      }
      this.consecutiveL1 = 0
    } else {
      // mode === 'auto'
      const aboveL2 =
        (effCpu !== null && effCpu >= THERMAL_THRESHOLDS.auto.l2CpuEnter) ||
        (nvme !== null && nvme >= THERMAL_THRESHOLDS.auto.l2NvmeEnter)
      const belowL2Exit =
        (effCpu === null || effCpu <= THERMAL_THRESHOLDS.auto.l2CpuExit) &&
        (nvme === null || nvme <= THERMAL_THRESHOLDS.auto.l2NvmeExit)
      const aboveL1 =
        (effCpu !== null && effCpu >= THERMAL_THRESHOLDS.auto.l1CpuEnter) ||
        (nvme !== null && nvme >= THERMAL_THRESHOLDS.auto.l1NvmeEnter)
      const belowL1Exit =
        (effCpu === null || effCpu <= THERMAL_THRESHOLDS.auto.l1CpuExit) &&
        (nvme === null || nvme <= THERMAL_THRESHOLDS.auto.l1NvmeExit)

      if (aboveL2 || this.critical) {
        this.consecutiveL2++
        this.consecutiveL1++
        if (this.consecutiveL2 >= 2 || this.critical) this.level = 2
        else if (this.level === 0 && this.consecutiveL1 >= 2) this.level = 1
      } else if (aboveL1) {
        this.consecutiveL2 = 0
        this.consecutiveL1++
        if (this.level === 0 && this.consecutiveL1 >= 2) {
          this.level = 1
        } else if (this.level === 2 && belowL2Exit && heldLongEnough) {
          this.level = 1
        }
      } else {
        this.consecutiveL1 = 0
        this.consecutiveL2 = 0
        if (this.level === 2 && belowL2Exit && heldLongEnough) {
          this.level = belowL1Exit ? 0 : 1
        } else if (this.level === 1 && belowL1Exit && heldLongEnough) {
          this.level = 0
        }
      }
    }

    const levelChanged = this.level !== prevLevel
    if (levelChanged) this.lastLevelChangeAt = now

    const plan = computeThrottlePlan(this.level, onlineCpus)
    const needsApply =
      this.lastAppliedLevel !== this.level ||
      (this.level > 0 &&
        now - this.lastAppliedAt >= THERMAL_THRESHOLDS.reapplyMs)

    let shouldNotifyCritical = false
    if (
      this.critical &&
      (this.lastCriticalNotifyAt === 0 ||
        now - this.lastCriticalNotifyAt >= THERMAL_THRESHOLDS.notifyCooldownMs)
    ) {
      this.lastCriticalNotifyAt = now
      shouldNotifyCritical = true
    }

    const warmWarning =
      mode === 'off' &&
      !this.critical &&
      ((effCpu !== null && effCpu >= THERMAL_THRESHOLDS.warnOffCpu) ||
        (nvme !== null && nvme >= THERMAL_THRESHOLDS.warnOffNvme))

    return {
      reading,
      mode,
      level: this.level,
      plan,
      critical: this.critical,
      warmWarning,
      hotSource,
      shouldNotifyCritical,
      levelChanged,
      needsApply,
    }
  }
}

export type ProcStatSample = {
  used: number
  iowait: number
  total: number
}

export function parseProcStat(content: string): ProcStatSample | null {
  const firstLine = content.split('\n', 1)[0]
  if (!firstLine || !firstLine.startsWith('cpu ')) return null
  const fields = firstLine.trim().split(/\s+/).slice(1).map(Number)
  if (fields.length < 7 || fields.slice(0, 7).some((n) => !Number.isFinite(n)))
    return null
  const [user, nice, system, idle, iowait, irq, softirq] = fields
  const used = user + nice + system + irq + softirq
  const total = used + idle + iowait
  return { used, iowait, total }
}

export function parseMeminfo(
  content: string,
): { totalBytes: number; availableBytes: number; usedPct: number } | null {
  let totalKb: number | null = null
  let availKb: number | null = null
  let freeKb: number | null = null
  let buffersKb = 0
  let cachedKb = 0
  for (const line of content.split('\n')) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line)
    if (!match) continue
    const key = match[1]
    const val = Number(match[2])
    if (key === 'MemTotal') totalKb = val
    else if (key === 'MemAvailable') availKb = val
    else if (key === 'MemFree') freeKb = val
    else if (key === 'Buffers') buffersKb = val
    else if (key === 'Cached') cachedKb = val
  }
  if (totalKb === null || totalKb <= 0) return null
  const effectiveAvailKb =
    availKb !== null
      ? availKb
      : freeKb !== null
        ? freeKb + buffersKb + cachedKb
        : null
  if (effectiveAvailKb === null) return null
  const totalBytes = totalKb * 1024
  const availableBytes = effectiveAvailKb * 1024
  const usedPct = Math.min(
    100,
    Math.max(0, ((totalBytes - availableBytes) / totalBytes) * 100),
  )
  return { totalBytes, availableBytes, usedPct }
}

export function parsePsi(content: string): PsiMetric | null {
  const some = /^some\s+avg10=([\d.]+)\s+avg60=([\d.]+)/m.exec(content)
  const full = /^full\s+avg10=([\d.]+)\s+avg60=([\d.]+)/m.exec(content)
  if (!some) return null
  return {
    someAvg10: Number(some[1]),
    someAvg60: Number(some[2]),
    fullAvg10: full ? Number(full[1]) : 0,
    fullAvg60: full ? Number(full[2]) : 0,
  }
}

export async function readProcessRssBytes(
  procRoot = '/proc',
): Promise<number | null> {
  let maxRssBytes: number | null = null
  try {
    const entries = await readdir(procRoot)
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue
      const comm = await readTrimmed(join(procRoot, entry, 'comm'))
      if (comm !== 'nethermind') continue
      const cmdline = await readTrimmed(join(procRoot, entry, 'cmdline'))
      if (!cmdline) continue
      const normalized = cmdline.replace(/\0/g, ' ')
      if (
        normalized.startsWith('/nethermind/nethermind') &&
        normalized.includes('--config=mainnet')
      ) {
        const status = await readTrimmed(join(procRoot, entry, 'status'))
        if (!status) continue
        const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status)
        if (m) {
          const bytes = Number(m[1]) * 1024
          if (maxRssBytes === null || bytes > maxRssBytes) maxRssBytes = bytes
        }
      }
    }
  } catch {
    // Ignore if /proc inspection is restricted.
  }
  return maxRssBytes
}

/**
 * Samples host CPU utilization, load average, RAM usage, Linux PSI pressure,
 * and Nethermind's own resident memory footprint directly from `/proc`.
 */
export type RawHostProcBundle = {
  statRaw: string | null
  memRaw: string | null
  loadavgRaw: string | null
  cpuPsiRaw: string | null
  memPsiRaw: string | null
  ioPsiRaw: string | null
  nethermindRssBytes: number | null
}

/**
 * Build a single POSIX shell command to read real host `/proc` metrics from
 * inside the subcontainer (bypassing LXCFS per-container `/proc/meminfo`
 * virtualization in the outer service container) plus Nethermind's exact VmRSS.
 */
export function buildHostProcSampleCommand(): string[] {
  const script = [
    'echo "===STAT==="',
    'head -n 1 /proc/stat 2>/dev/null || true',
    'echo "===MEMINFO==="',
    'grep -E "^(MemTotal|MemFree|MemAvailable|Buffers|Cached):" /proc/meminfo 2>/dev/null || true',
    'echo "===LOADAVG==="',
    'cat /proc/loadavg 2>/dev/null || true',
    'echo "===PSI_CPU==="',
    'cat /proc/pressure/cpu 2>/dev/null || true',
    'echo "===PSI_MEM==="',
    'cat /proc/pressure/memory 2>/dev/null || true',
    'echo "===PSI_IO==="',
    'cat /proc/pressure/io 2>/dev/null || true',
    'echo "===RSS==="',
    'for p in /proc/[0-9]*; do',
    '  [ -r "$p/comm" ] && [ -r "$p/cmdline" ] || continue',
    '  [ "$(cat "$p/comm" 2>/dev/null)" = "nethermind" ] || continue',
    '  cmd=$(tr "\\000" " " < "$p/cmdline" 2>/dev/null)',
    '  case "$cmd" in',
    '    "/nethermind/nethermind"*"--config=mainnet"*) grep "^VmRSS:" "$p/status" 2>/dev/null; break ;;',
    '  esac',
    'done',
  ].join('\n')
  return ['sh', '-c', script]
}

export function parseRawHostProcBundle(stdout: string): RawHostProcBundle {
  const sections: Record<string, string[]> = {}
  let current: string | null = null
  for (const line of stdout.split('\n')) {
    const marker = /^===([A-Z_]+)===$/.exec(line.trim())
    if (marker) {
      current = marker[1]
      sections[current] = []
    } else if (current) {
      sections[current].push(line)
    }
  }
  const get = (key: string): string | null => {
    const text = (sections[key] ?? []).join('\n').trim()
    return text.length > 0 ? text : null
  }
  const rssRaw = get('RSS')
  const rssMatch = rssRaw ? /^VmRSS:\s+(\d+)\s+kB/m.exec(rssRaw) : null
  return {
    statRaw: get('STAT'),
    memRaw: get('MEMINFO'),
    loadavgRaw: get('LOADAVG'),
    cpuPsiRaw: get('PSI_CPU'),
    memPsiRaw: get('PSI_MEM'),
    ioPsiRaw: get('PSI_IO'),
    nethermindRssBytes: rssMatch ? Number(rssMatch[1]) * 1024 : null,
  }
}

export function parseLoadavg(content: string): [number, number] | null {
  const parts = content.trim().split(/\s+/)
  if (parts.length < 2) return null
  const load1m = Number(parts[0])
  const load5m = Number(parts[1])
  if (!Number.isFinite(load1m) || !Number.isFinite(load5m)) return null
  return [load1m, load5m]
}

/**
 * Samples host CPU utilization, load average, RAM usage, Linux PSI pressure,
 * and Nethermind's own resident memory footprint.
 */
export class SystemResourceSampler {
  private prevStat: ProcStatSample | null = null
  private consecutiveHighCpu = 0

  sampleFromRaw(raw: RawHostProcBundle): SystemResourceSnapshot {
    let cpuUsedPct: number | null = null
    let cpuIowaitPct: number | null = null
    const currentStat = raw.statRaw ? parseProcStat(raw.statRaw) : null
    if (currentStat) {
      if (this.prevStat) {
        const dTotal = currentStat.total - this.prevStat.total
        const dUsed = currentStat.used - this.prevStat.used
        const dIowait = currentStat.iowait - this.prevStat.iowait
        if (dTotal > 0) {
          cpuUsedPct = Math.min(100, Math.max(0, (dUsed / dTotal) * 100))
          cpuIowaitPct = Math.min(100, Math.max(0, (dIowait / dTotal) * 100))
        }
      }
      this.prevStat = currentStat
    }

    if (cpuUsedPct !== null && cpuUsedPct >= RESOURCE_THRESHOLDS.highCpuPct) {
      this.consecutiveHighCpu++
    } else {
      this.consecutiveHighCpu = 0
    }

    const mem = raw.memRaw ? parseMeminfo(raw.memRaw) : null
    const parsedLoad = raw.loadavgRaw ? parseLoadavg(raw.loadavgRaw) : null
    const [load1m, load5m] = parsedLoad ?? loadavg()
    const cpuCount = Math.max(1, availableParallelism())

    return {
      cpuUsedPct,
      cpuIowaitPct,
      load1m,
      load5m,
      cpuCount,
      memTotalBytes: mem?.totalBytes ?? null,
      memAvailableBytes: mem?.availableBytes ?? null,
      memUsedPct: mem?.usedPct ?? null,
      nethermindRssBytes: raw.nethermindRssBytes,
      cpuPsi: raw.cpuPsiRaw ? parsePsi(raw.cpuPsiRaw) : null,
      memPsi: raw.memPsiRaw ? parsePsi(raw.memPsiRaw) : null,
      ioPsi: raw.ioPsiRaw ? parsePsi(raw.ioPsiRaw) : null,
      sustainedHighCpu: this.consecutiveHighCpu >= 2,
    }
  }

  async sample(procRoot = '/proc'): Promise<SystemResourceSnapshot> {
    const [
      statRaw,
      memRaw,
      loadavgRaw,
      cpuPsiRaw,
      memPsiRaw,
      ioPsiRaw,
      nethermindRssBytes,
    ] = await Promise.all([
      readTrimmed(join(procRoot, 'stat')),
      readTrimmed(join(procRoot, 'meminfo')),
      readTrimmed(join(procRoot, 'loadavg')),
      readTrimmed(join(procRoot, 'pressure/cpu')),
      readTrimmed(join(procRoot, 'pressure/memory')),
      readTrimmed(join(procRoot, 'pressure/io')),
      readProcessRssBytes(procRoot),
    ])

    return this.sampleFromRaw({
      statRaw,
      memRaw,
      loadavgRaw,
      cpuPsiRaw,
      memPsiRaw,
      ioPsiRaw,
      nethermindRssBytes,
    })
  }
}

export function formatTempSummary(reading: ThermalReading): string | null {
  const parts: string[] = []
  if (reading.cpuC !== null) parts.push(`CPU ${Math.round(reading.cpuC)}°C`)
  if (reading.nvmeC !== null) parts.push(`NVMe ${Math.round(reading.nvmeC)}°C`)
  if (parts.length === 0 && reading.maxC !== null) {
    parts.push(`${Math.round(reading.maxC)}°C`)
  }
  return parts.length > 0 ? parts.join(' • ') : null
}
