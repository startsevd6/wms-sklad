import { EPS } from '../../domain/events';

export const inventoryDeviceMismatch = (deviceCount: number, quantity: number): boolean =>
  deviceCount > 0 && quantity > EPS && Math.abs(deviceCount - quantity) > EPS;
