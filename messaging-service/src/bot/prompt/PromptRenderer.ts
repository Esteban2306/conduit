import { Injectable } from '@nestjs/common';
import { ResolvedVariables } from './VariableResolver';

@Injectable()
export class PromptRenderer {
  render(template: string, vars: ResolvedVariables): string {
    // Las variables del prompt son texto, números o banderas: nunca objetos.
    const values = vars as unknown as Record<
      string,
      string | number | boolean | undefined
    >;
    let result = template.replace(
      /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
      (_, key: string, content: string) => {
        const value = values[key];
        return String(value ?? '').trim() ? content : '';
      },
    );

    result = result.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
      String(values[key] ?? ''),
    );

    return result.replace(/\n{3,}/g, '\n\n').trim();
  }
}
