import { describe, expect, it } from 'vitest'
import {
  emptyItemExec,
  emptyItemSel,
  emptyQcReview,
  ITP_LIBRARY_PLAN_SCHEMA_VERSION,
  type ItpLibraryPlanPayload,
} from '../types/itpLibraryPlan'
import {
  diffItpLibraryPlanChanges,
  mergeItpLibraryPlanChanges,
} from './itpLibraryStorage'

function basePlan(): ItpLibraryPlanPayload {
  return {
    v: ITP_LIBRARY_PLAN_SCHEMA_VERSION,
    kind: 'library_plan',
    valveSnapshot: {
      valveId: 'V-1',
      customer: 'Acme',
      valveType: 'Gate',
      size: '2',
      pressureClass: '150',
      jobType: 'repair',
      cell: null,
      material: null,
      description: null,
      dueDate: null,
    },
    jobType: 'repair',
    valveType: 'Gate',
    sel: {
      a: { ...emptyItemSel(), included: true },
      b: { ...emptyItemSel(), included: true },
    },
    custom: [],
    exec: {
      a: { ...emptyItemExec(), notes: 'start-a' },
      b: { ...emptyItemExec(), notes: 'start-b' },
    },
    attachments: [],
    qcReview: emptyQcReview(),
    inspector: '',
    inspDate: '',
    qcMgr: '',
    qcDate: '',
    notes: '',
    updatedAt: '2026-12-22T12:00:00.000Z',
  }
}

describe('merge-and-save ITP plan changes', () => {
  it('keeps both saves when two devices change different items', () => {
    const start = basePlan()
    const device1: ItpLibraryPlanPayload = {
      ...start,
      exec: {
        ...start.exec,
        a: { ...start.exec.a, notes: 'from tablet 1', done: true },
      },
    }
    const afterFirst = mergeItpLibraryPlanChanges(
      start,
      device1,
      diffItpLibraryPlanChanges(start, device1),
    )

    const device2: ItpLibraryPlanPayload = {
      ...start,
      exec: {
        ...start.exec,
        b: { ...start.exec.b, notes: 'from tablet 2', done: true },
      },
    }
    const afterSecond = mergeItpLibraryPlanChanges(
      afterFirst,
      device2,
      diffItpLibraryPlanChanges(start, device2),
    )

    expect(afterSecond.exec.a.notes).toBe('from tablet 1')
    expect(afterSecond.exec.a.done).toBe(true)
    expect(afterSecond.exec.b.notes).toBe('from tablet 2')
    expect(afterSecond.exec.b.done).toBe(true)
  })

  it('keeps the later save when both devices change the same item', () => {
    const start = basePlan()
    const earlier: ItpLibraryPlanPayload = {
      ...start,
      exec: {
        ...start.exec,
        a: { ...start.exec.a, notes: 'first writer' },
      },
    }
    const afterFirst = mergeItpLibraryPlanChanges(
      start,
      earlier,
      diffItpLibraryPlanChanges(start, earlier),
    )
    const later: ItpLibraryPlanPayload = {
      ...start,
      exec: {
        ...start.exec,
        a: { ...start.exec.a, notes: 'later writer' },
      },
    }
    const afterSecond = mergeItpLibraryPlanChanges(
      afterFirst,
      later,
      diffItpLibraryPlanChanges(afterFirst, later),
    )

    expect(afterSecond.exec.a.notes).toBe('later writer')
    expect(afterSecond.exec.b.notes).toBe('start-b')
  })
})
