import { describe, expect, it } from 'vitest';
import { SHIPMENT_STEPS, STATUS_LABELS, stepState } from './shipment-status';

describe('shipment status', () => {
  it('A_step_is_done_before_the_status_current_at_it_and_todo_after', () => {
    expect(SHIPMENT_STEPS.map((step) => stepState(step, 'PickedUp'))).toEqual(['done', 'current', 'todo', 'todo']);
    expect(SHIPMENT_STEPS.map((step) => stepState(step, 'Preparing'))).toEqual(['current', 'todo', 'todo', 'todo']);
  });

  it('At_delivered_every_step_is_done', () => {
    // tests/e2e/delivery.spec.ts ends on exactly this: four steps, each `data-state="done"`.
    expect(SHIPMENT_STEPS.map((step) => stepState(step, 'Delivered'))).toEqual(['done', 'done', 'done', 'done']);
  });

  it('Every_status_has_a_label', () => {
    expect(SHIPMENT_STEPS.map((step) => STATUS_LABELS[step])).toEqual([
      'Preparing',
      'Picked up',
      'In transit',
      'Delivered',
    ]);
  });
});
