CREATE UNIQUE INDEX uq_shift_cash_manual_request ON shift_cash_movements (shift_id, reference_id) WHERE reference_type = 'MANUAL_CASH';
