import { AppError } from './errors.js';

export function minor(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppError('invalid_amount', `${field} must be a non-negative integer in minor units`, 400, {
      field,
      value,
    });
  }
  return value;
}

export function positiveMinor(value, field) {
  const amount = minor(value, field);
  if (amount === 0) {
    throw new AppError('invalid_amount', `${field} must be greater than zero`, 400, { field });
  }
  return amount;
}

export function positiveInt(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError('invalid_value', `${field} must be a positive integer`, 400, { field, value });
  }
  return value;
}
