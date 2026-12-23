export type ClassValue = string | false | null | undefined;

/** Joins class names and drops the falsy ones: `cx('a', open && 'b')`. */
export const cx = (...values: ClassValue[]): string => values.filter(Boolean).join(' ');
