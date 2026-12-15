export type LaborHours = {
  disassemble: number; machine: number; shopRepair: number
  fieldRepair: number; assemble: number; actuator: number
}
export type DayFlag = '' | 'OT' | 'HOL'
export type TripDay = { flag: DayFlag; adjust: number }
export type Trip = {
  startDate: string // yyyy-mm-dd, '' when not set
  crew: number; hoursPerDay: number; days: number
  supervisors: number; standbyDays: number
  dayOverrides: Record<number, TripDay> // key = day index, 0 = first day
}
export type EstimateInput = {
  trips: Trip[]
  hoursToSite: number; milesToSite: number; runners: number
  trainingHoursPerTech: number
  mobileShop: boolean; siteShopAvailable: boolean
  valves: { hours: LaborHours; partsCost: number }[]
  partsMargin: number // 0.25 = 25% margin, so sell = cost / 0.75
}

// The workbook only knows two pressure classes: under 600 is "599", 600 and up is "600".
// Control DS rows are stored as class 99999, meaning any class.
export function laborKey(type: string, size: string, valveClass: string): string {
  const cls = type.trim().toLowerCase() === 'control ds'
    ? '99999'
    : valveClass.trim() === '' ? '' : Number(valveClass) < 600 ? '599' : '600'
  return `${type} ${size} ${cls}`.trim().toLowerCase()
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
const perValve = (h: LaborHours) =>
  h.disassemble + h.machine + h.shopRepair + h.fieldRepair + h.assemble + h.actuator
const trucks = (crew: number) => (crew === 1 ? 1 : Math.ceil(crew / 3))
const cleanCeil = (n: number) => Math.ceil(Number(n.toFixed(6))) // 4.0000001 is 4, not 5

export function splitTrip(trip: Trip) {
  const out = { techReg: 0, superReg: 0, techOT: 0, superOT: 0, techDT: 0, superDT: 0 }
  const techs = trip.crew - trip.supervisors
  for (let i = 0; i < trip.days; i += 1) {
    const day = trip.dayOverrides[i] ?? { flag: '', adjust: 0 }
    const hours = trip.hoursPerDay + day.adjust
    let weekday = 1 // no start date: treat as a plain weekday
    if (trip.startDate) {
      const d = new Date(`${trip.startDate}T12:00:00`)
      d.setDate(d.getDate() + i)
      weekday = d.getDay()
    }
    let reg = 0; let ot = 0; let dt = 0
    if (day.flag === 'OT') ot = hours
    else if (day.flag === 'HOL' || weekday === 0) dt = hours
    else if (weekday === 6) ot = hours
    else { reg = Math.min(hours, 8); ot = Math.max(hours - 8, 0) }
    out.techReg += reg * techs; out.techOT += ot * techs; out.techDT += dt * techs
    out.superReg += reg * trip.supervisors; out.superOT += ot * trip.supervisors
    out.superDT += dt * trip.supervisors
  }
  return out
}

export function calculateEstimate(input: EstimateInput) {
  const trips = input.trips.filter((t) => t.crew > 0)
  const splits = trips.map(splitTrip)
  const tripHours = trips.map((t) => {
    let adjust = 0
    for (let i = 0; i < t.days; i += 1) adjust += t.dayOverrides[i]?.adjust ?? 0
    return t.crew * (t.hoursPerDay * t.days + adjust)
  })
  const fieldLoading = sum(tripHours)
  const crewTotal = sum(trips.map((t) => t.crew))

  const standby = sum(trips.map((t) => t.standbyDays * t.crew))
  const hotelNights = sum(trips.map((t) => t.crew * t.days - t.crew)) + standby
  const perDiemDays = sum(trips.map((t) => t.crew * t.days)) + standby
  const mileage =
    2 * input.milesToSite * sum(trips.map((t) => trucks(t.crew))) + input.runners * 2 * input.milesToSite
  const runnerHours = input.runners * Math.ceil(input.hoursToSite) * 2

  // Machining and shop repair count as field hours only with a site shop or our mobile shop.
  const machiningInField = input.mobileShop || input.siteShopAvailable
  const col = (key: keyof LaborHours) => sum(input.valves.map((v) => v.hours[key]))
  const machineAndShop = col('machine') + col('shopRepair')
  const fieldValveHours =
    col('disassemble') + col('fieldRepair') + col('assemble') + col('actuator') +
    (machiningInField ? machineAndShop : 0)
  const shopMechanicHours = machiningInField ? 0 : col('shopRepair')
  const shopMachineHours = machiningInField ? 0 : col('machine')
  const shopValveHours = shopMechanicHours + shopMachineHours

  const maxCrew = Math.max(0, ...trips.map((t) => t.crew))
  const trainingHours = maxCrew * input.trainingHoursPerTech
  const travelEachWay = cleanCeil(crewTotal * input.hoursToSite * 1.1)
  const setupHours = fieldLoading - travelEachWay * 2 - fieldValveHours - trainingHours

  const partsSell = input.valves.map((v) => v.partsCost / (1 - input.partsMargin))
  const partsSellTotal = sum(partsSell)
  const valveHours = input.valves.map((v) => perValve(v.hours))
  const total = (key: keyof ReturnType<typeof splitTrip>) => sum(splits.map((s) => s[key]))
  return {
    tripHours, fieldLoading, tripCount: trips.length,
    techReg: total('techReg'), superReg: total('superReg'), techOT: total('techOT'),
    superOT: total('superOT'), techDT: total('techDT'), superDT: total('superDT'),
    standby, hotelNights, perDiemDays, mileage, runnerHours,
    valveHours, fieldValveHours, shopValveHours,
    shopMechanicHours, shopMachineHours,
    totalHours: fieldLoading + shopValveHours + runnerHours,
    trainingHours, travelEachWay, setupHours,
    partsSell, partsSellTotal,
  }
}

/** Hours the trips must cover, the hours the crew is scheduled, and the leftover setup time. */
export function laborBalance(est: Pick<Estimate, 'fieldValveHours' | 'trainingHours' | 'travelEachWay' | 'fieldLoading'>): {
  required: number
  scheduled: number
  shortBy: number
  extra: number
  setupAllowance: number
} {
  const required = est.fieldValveHours + est.trainingHours + est.travelEachWay * 2
  const scheduled = est.fieldLoading
  const gap = scheduled - required
  return {
    required,
    scheduled,
    shortBy: gap < 0 ? Math.abs(gap) : 0,
    extra: gap > 0 ? gap : 0,
    setupAllowance: Math.max(0, gap),
  }
}

export type Estimate = ReturnType<typeof calculateEstimate>
export type RateKey =
  | 'tech_reg' | 'tech_ot' | 'tech_dt' | 'super_reg' | 'super_ot' | 'super_dt'
  | 'shop_mechanic' | 'shop_machinist' | 'runner' | 'mile' | 'hotel' | 'per_diem'
export type Rates = Partial<Record<RateKey, number | null>>

export function priceEstimate(est: Estimate, rates: Rates, otherCharges: number) {
  const quantities: [RateKey, number][] = [
    ['tech_reg', est.techReg], ['tech_ot', est.techOT], ['tech_dt', est.techDT],
    ['super_reg', est.superReg], ['super_ot', est.superOT], ['super_dt', est.superDT],
    ['shop_mechanic', est.shopMechanicHours], ['shop_machinist', est.shopMachineHours],
    ['runner', est.runnerHours], ['mile', est.mileage],
    ['hotel', est.hotelNights], ['per_diem', est.perDiemDays],
  ]
  const used = quantities.filter(([, quantity]) => quantity !== 0)
  const missingRates = used.filter(([key]) => rates[key] == null).map(([key]) => key)
  const lines = used.map(([key, quantity]) => ({
    key, quantity, rate: rates[key] ?? null, amount: quantity * (rates[key] ?? 0),
  }))
  const subtotal = sum(lines.map((line) => line.amount)) + est.partsSellTotal + otherCharges
  // A missing rate must never look like a free line, so there is no total until it is set.
  return { lines, missingRates, suggestedTotal: missingRates.length ? null : Math.round(subtotal) }
}

// Spreads the quote total over the valves by hours, after each valve's own parts.
export function splitByValve(est: Estimate, quoteTotal: number) {
  const allHours = sum(est.valveHours)
  const laborDollars = quoteTotal - est.partsSellTotal
  const perItem = est.valveHours.map((hours, i) =>
    quoteTotal > 0 && allHours > 0
      ? Math.round(laborDollars * (hours / allHours) + est.partsSell[i])
      : 0)
  return { perItem, perItemTotal: sum(perItem) }
}
