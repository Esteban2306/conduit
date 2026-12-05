import type { WAMessage } from '@whiskeysockets/baileys';
import type { BuiltPrompt } from 'src/bot/prompt/PromptEngine';
import type { SystemBlocks } from 'src/bot/ai/interface/AiProvider';

/** Funciones puras del turno del bot, extraídas de BotRouter sin cambios de lógica. */

export const OWNER_ACTIVE_DISCARD_MS = 30_000;
export const TEAM_RESUME_MIN_TOKENS = 2_000;

export const COMPLETED_CLAIM =
  /\b(?:qued[oó]|quedaron|ya est[aá]|fue|ha sido|se (?:agend[oó]|reserv[oó]|cancel[oó]|reagend[oó]|registr[oó]|cre[oó]))\s*(?:ya\s*)?(?:agendad[ao]s?|reservad[ao]s?|cancelad[ao]s?|reagendad[ao]s?|confirmad[ao]s?|registrad[ao]s?|cread[ao]s?)?\b/i;
export const ACTION_PROPOSAL =
  /\b(?:confirm|agend|apart|reserv|separ|cancel|reagend|registr)/i;

export const slotConfirmedInstruction = (said: string) =>
  `ATENCIÓN: la clienta aceptó («${said.slice(0, 200)}») el día y la hora que le propusiste. Ejecuta ahora la acción con la herramienta que corresponde (crear la reserva o reagendar) usando los datos que ya están en la conversación. No vuelvas a consultar listas ni disponibilidad, no pidas otra confirmación y no anuncies que vas a verificar: responde según el resultado real de la herramienta.`;

export const RECONFIRMATION =
  /\b(?:te (?:funciona|sirve|queda|parece)|est[aá] bien|de acuerdo|correcto|seguro|lo dejamos|la dejamos)\b/i;

export const UNCONFIRMED_ACTION_TEXT =
  'Perdona, no alcancé a completarlo. ¿Me confirmas de nuevo para intentarlo?';

export const COMPLETED_WORD =
  /\b(?:agendad[ao]|reservad[ao]|apartad[ao]|separad[ao]|cancelad[ao]|reagendad[ao]|confirmad[ao]|registrad[ao]|cread[ao])\b|\bse (?:agend[oó]|reserv[oó]|cancel[oó]|reagend[oó]|registr[oó]|cre[oó])\b/i;

export function claimsCompleted(text: string): boolean {
  return COMPLETED_CLAIM.test(text) && COMPLETED_WORD.test(text);
}

export function extractContent(message: WAMessage): {
  text: string | null;
  hasImage: boolean;
  imageBuffer: Buffer | null;
} {
  const msg = message.message;

  if (!msg) return { text: null, hasImage: false, imageBuffer: null };

  if (msg.conversation) {
    return { text: msg.conversation, hasImage: false, imageBuffer: null };
  }

  if (msg.extendedTextMessage?.text) {
    return {
      text: msg.extendedTextMessage.text,
      hasImage: false,
      imageBuffer: null,
    };
  }

  if (msg.imageMessage) {
    return {
      text: msg.imageMessage.caption ?? null,
      hasImage: true,
      imageBuffer: null,
    };
  }

  if (msg.documentMessage) {
    return {
      text: msg.documentMessage.caption ?? '[documento]',
      hasImage: false,
      imageBuffer: null,
    };
  }

  if (msg.audioMessage) {
    return { text: '[audio]', hasImage: false, imageBuffer: null };
  }

  return { text: null, hasImage: false, imageBuffer: null };
}

export function isTooSimilar(a: string, b: string): boolean {
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return false;

  if (na === nb) return true;

  if (na.includes(nb) || nb.includes(na)) return true;

  return false;
}

export function compactJson(value: unknown, maxChars: number): string {
  let text: string;
  try {
    text = JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'string' && v.startsWith('data:') ? '[archivo]' : v,
    );
  } catch {
    text = String(value);
  }
  text = text ?? '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

export function systemBlocksOf(prompt: BuiltPrompt): SystemBlocks | undefined {
  return prompt.cacheablePrompt
    ? {
        cacheable: prompt.cacheablePrompt,
        dynamic: prompt.dynamicPrompt ?? '',
      }
    : undefined;
}
