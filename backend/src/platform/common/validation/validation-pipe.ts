// Global request validation (BACKEND_DESIGN §5): unknown properties are
// rejected, payloads are transformed into DTO instances, and implicit type
// conversion is off. Failures become a 400 VALIDATION_FAILED problem with
// per-field errors. Rejected VALUES are never echoed back.
import { ValidationPipe, type ValidationError as ClassValidatorError } from '@nestjs/common';
import { ValidationError, type FieldError } from '../errors/domain-error';

const toCode = (constraint: string) =>
  constraint === 'whitelistValidation' ? 'UNKNOWN_FIELD' : constraint.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

export function flattenValidationErrors(errors: ClassValidatorError[], parent = ''): FieldError[] {
  const out: FieldError[] = [];
  for (const e of errors) {
    const field = parent ? `${parent}.${e.property}` : e.property;
    for (const [constraint, message] of Object.entries(e.constraints ?? {})) {
      out.push({ field, code: toCode(constraint), message: constraint === 'whitelistValidation' ? 'is not allowed' : message });
    }
    if (e.children?.length) out.push(...flattenValidationErrors(e.children, field));
  }
  return out;
}

export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    validationError: { target: false, value: false },
    stopAtFirstError: false,
    exceptionFactory: (errors) => new ValidationError(flattenValidationErrors(errors)),
  });
}
