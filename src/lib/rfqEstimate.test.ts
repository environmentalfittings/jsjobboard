import { describe, expect, it } from 'vitest'
import {
  calculateEstimate,
  laborKey,
  priceEstimate,
  splitByValve,
  type LaborHours,
  type Trip,
} from './rfqEstimate'

function hours(
  disassemble: number,
  machine: number,
  shopRepair: number,
  fieldRepair: number,
  assemble: number,
  actuator: number,
): LaborHours {
  return { disassemble, machine, shopRepair, fieldRepair, assemble, actuator }
}

function trip(partial: Omit<Trip, 'dayOverrides' | 'standbyDays'> & Partial<Pick<Trip, 'dayOverrides' | 'standbyDays'>>): Trip {
  return { dayOverrides: {}, standbyDays: 0, ...partial }
}

describe('rfq estimate', () => {
  it('matches workbook case A', () => {
    const est = calculateEstimate({
      trips: [trip({ startDate: '2025-08-11', crew: 4, hoursPerDay: 12, days: 3, supervisors: 1 })],
      hoursToSite: 11,
      milesToSite: 575,
      runners: 0,
      trainingHoursPerTech: 0,
      mobileShop: true,
      siteShopAvailable: false,
      partsMargin: 0.25,
      valves: [
        { hours: hours(6, 10, 5, 5, 6, 0), partsCost: 0 },
        { hours: hours(6, 10, 5, 5, 6, 0), partsCost: 0 },
        { hours: hours(10, 12, 6, 6, 10, 0), partsCost: 0 },
      ],
    })
    expect(est.techReg).toBe(72)
    expect(est.superReg).toBe(24)
    expect(est.techOT).toBe(36)
    expect(est.superOT).toBe(12)
    expect(est.techDT).toBe(0)
    expect(est.superDT).toBe(0)
    expect(est.hotelNights).toBe(8)
    expect(est.perDiemDays).toBe(12)
    expect(est.mileage).toBe(2300)
    expect(est.fieldValveHours).toBe(108)
    expect(est.travelEachWay).toBe(49)
    expect(est.totalHours).toBe(144)
  })

  it('matches workbook case B and the valve split', () => {
    const est = calculateEstimate({
      trips: [
        trip({
          startDate: '2027-01-07',
          crew: 4,
          hoursPerDay: 12,
          days: 5,
          supervisors: 1,
          standbyDays: 1,
          dayOverrides: { 0: { flag: 'OT', adjust: 0 }, 1: { flag: '', adjust: -4 } },
        }),
        trip({
          startDate: '2027-01-18',
          crew: 2,
          hoursPerDay: 10,
          days: 2,
          supervisors: 1,
          dayOverrides: { 0: { flag: 'HOL', adjust: 0 } },
        }),
      ],
      hoursToSite: 4.5,
      milesToSite: 260,
      runners: 1,
      trainingHoursPerTech: 2,
      mobileShop: false,
      siteShopAvailable: false,
      partsMargin: 0.25,
      valves: [
        { hours: hours(12, 10, 5, 5, 12, 32), partsCost: 3000 },
        { hours: hours(12, 10, 5, 5, 12, 32), partsCost: 0 },
        { hours: hours(20, 12, 6, 6, 20, 48), partsCost: 0 },
        { hours: hours(6, 4, 2, 2, 6, 8), partsCost: 750 },
      ],
    })
    expect(est.tripHours).toEqual([224, 40])
    expect(est.techReg).toBe(56)
    expect(est.superReg).toBe(24)
    expect(est.techOT).toBe(86)
    expect(est.superOT).toBe(30)
    expect(est.techDT).toBe(46)
    expect(est.superDT).toBe(22)
    expect(est.standby).toBe(4)
    expect(est.hotelNights).toBe(22)
    expect(est.perDiemDays).toBe(28)
    expect(est.mileage).toBe(2080)
    expect(est.runnerHours).toBe(10)
    expect(est.fieldValveHours).toBe(238)
    expect(est.shopValveHours).toBe(54)
    expect(est.totalHours).toBe(328)
    expect(est.trainingHours).toBe(8)
    expect(est.travelEachWay).toBe(30)
    expect(est.setupHours).toBe(-42)
    expect(splitByValve(est, 60000).perItem).toEqual([18315, 14315, 21096, 6274])
  })

  it('prices case B and refuses a total when a rate is missing', () => {
    const est = calculateEstimate({
      trips: [
        trip({
          startDate: '2027-01-07',
          crew: 4,
          hoursPerDay: 12,
          days: 5,
          supervisors: 1,
          standbyDays: 1,
          dayOverrides: { 0: { flag: 'OT', adjust: 0 }, 1: { flag: '', adjust: -4 } },
        }),
        trip({
          startDate: '2027-01-18',
          crew: 2,
          hoursPerDay: 10,
          days: 2,
          supervisors: 1,
          dayOverrides: { 0: { flag: 'HOL', adjust: 0 } },
        }),
      ],
      hoursToSite: 4.5,
      milesToSite: 260,
      runners: 1,
      trainingHoursPerTech: 2,
      mobileShop: false,
      siteShopAvailable: false,
      partsMargin: 0.25,
      valves: [
        { hours: hours(12, 10, 5, 5, 12, 32), partsCost: 3000 },
        { hours: hours(12, 10, 5, 5, 12, 32), partsCost: 0 },
        { hours: hours(20, 12, 6, 6, 20, 48), partsCost: 0 },
        { hours: hours(6, 4, 2, 2, 6, 8), partsCost: 750 },
      ],
    })
    const rates = {
      tech_reg: 100,
      tech_ot: 150,
      tech_dt: 200,
      super_reg: 120,
      super_ot: 180,
      super_dt: 240,
      shop_mechanic: 90,
      shop_machinist: 110,
      runner: 80,
      mile: 2,
      hotel: 150,
      per_diem: 60,
    }
    expect(priceEstimate(est, rates, 500).suggestedTotal).toBe(62280)
    const missing = priceEstimate(est, { ...rates, mile: null }, 500)
    expect(missing.suggestedTotal).toBeNull()
    expect(missing.missingRates).toEqual(['mile'])
  })

  it('prices a shop-only job the way the workbook does', () => {
    const est = calculateEstimate({
      trips: [],
      hoursToSite: 4.5,
      milesToSite: 0,
      runners: 0,
      trainingHoursPerTech: 0,
      mobileShop: false,
      siteShopAvailable: false,
      partsMargin: 0.25,
      valves: [{ hours: hours(12, 10, 5, 5, 12, 0), partsCost: 300 }],
    })
    expect(est.shopMechanicHours).toBe(5)
    expect(est.shopMachineHours).toBe(10)
    expect(est.totalHours).toBe(15)
    expect(est.fieldValveHours).toBe(29)
    const priced = priceEstimate(est, { shop_mechanic: 90, shop_machinist: 110 }, 0)
    expect(priced.suggestedTotal).toBe(1950)
  })

  it('looks up Control DS by size with class 99999 for any class', () => {
    expect(laborKey('Control DS', '6', '600')).toBe('control ds 6 99999')
    expect(laborKey('Control DS', '6', '150')).toBe('control ds 6 99999')
    expect(laborKey('Gate', '6', '600')).toBe('gate 6 600')
  })
})
