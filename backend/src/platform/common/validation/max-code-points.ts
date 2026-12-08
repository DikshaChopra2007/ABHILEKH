// Length limit counted in Unicode code points: what PostgreSQL VARCHAR(n) counts.
//
// class-validator's @MaxLength (validator.js isLength) counts code points but does not count
// emoji variation selectors (U+FE0E / U+FE0F), so a value such as '❤️' × 1001 passes
// @MaxLength(2000) although it is 2002 code points and VARCHAR(2000) refuses it (→ a 500 instead
// of a 400). JS `.length` is wrong too: it counts UTF-16 units (an emoji is 2).
//
// The constraint keeps the name 'maxLength' and @MaxLength's message, so a refusal is reported
// exactly as before (400 VALIDATION_FAILED, field code MAX_LENGTH). Unicode defect fix, 2026-12-08.
import { ValidateBy, buildMessage, type ValidationOptions } from 'class-validator';

export const codePointLength = (value: string): number => Array.from(value).length;

export function MaxCodePoints(max: number, options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'maxLength',
      constraints: [max],
      validator: {
        validate: (value: unknown) => typeof value === 'string' && codePointLength(value) <= max,
        defaultMessage: buildMessage((each) => `${each}$property must be shorter than or equal to $constraint1 characters`, options),
      },
    },
    options,
  );
}
