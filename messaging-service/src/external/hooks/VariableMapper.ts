import { Injectable, Logger } from '@nestjs/common';
import {
  getNestedValue,
  valueToText,
} from 'src/shared/utils/nested-value.util';

export interface MappingRule {
  [sourcePath: string]: string;
}

export interface MappedVariable {
  namespace: string;
  key: string;
  value: string;
}

@Injectable()
export class VariableMapper {
  private readonly logger = new Logger(VariableMapper.name);

  map(rules: MappingRule, payload: Record<string, unknown>): MappedVariable[] {
    const result: MappedVariable[] = [];

    for (const [sourcePath, targetPattern] of Object.entries(rules)) {
      const value = getNestedValue(payload, sourcePath);

      if (value === undefined || value === null) {
        this.logger.debug(
          `VariableMapper: path "${sourcePath}" no encontrado en payload`,
        );
        continue;
      }

      const resolvedTarget = this.interpolate(targetPattern, payload);

      const dotIndex = resolvedTarget.indexOf('.');

      if (dotIndex === -1) {
        result.push({
          namespace: 'vars',
          key: resolvedTarget,
          value: valueToText(value),
        });
      } else {
        const namespace = resolvedTarget.slice(0, dotIndex);
        const key = resolvedTarget.slice(dotIndex + 1);
        result.push({ namespace, key, value: valueToText(value) });
      }
    }

    return result;
  }

  private interpolate(
    template: string,
    payload: Record<string, unknown>,
  ): string {
    return template.replace(/\{\{([^}]+)\}\}/g, (_, path: string) => {
      const value = getNestedValue(payload, path.trim());

      if (value === undefined || value === null) {
        this.logger.warn(
          `VariableMapper: interpolación {{${path}}} no resuelta`,
        );
        return `unknown`;
      }
      return valueToText(value);
    });
  }
}
