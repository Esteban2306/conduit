import { registerDecorator, ValidationOptions } from 'class-validator';
import { isSafeOutboundUrlSync } from './outbound-url';

/** URL http(s) sin credenciales y, en producción, sin host interno literal (anti-SSRF). */
export function IsSafeOutboundUrl(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isSafeOutboundUrl',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} debe ser una URL http(s) pública`,
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && isSafeOutboundUrlSync(value),
      },
    });
}
