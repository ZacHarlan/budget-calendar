import { moneyFormat, type MoneyFormat } from '../../services/money';

/**
 * How components show an amount: always through here (arch-tested), never by
 * formatting cents themselves, so every figure in the app looks the same.
 */
export function useMoney(): MoneyFormat {
  return moneyFormat;
}
