import {
  SILENT_RESUME_KEY,
  AWAITING_ADVICE_KEY,
  AWAITING_TEAM_KEY,
  PHOTO_REQUESTED_KEY,
  TEAM_ANSWER_KEY,
} from 'src/bot/router/team-reply';
import { Injectable } from '@nestjs/common';
import { ConversationContext } from 'src/bot/conversation/interfaces/ConversationContext';
import { FACTS_KEY, renderFacts } from 'src/bot/specialists/facts';
import { IMAGE_WARNING_KEY } from 'src/bot/conversation/image-warning';
import { FIRED_AT_PREFIX } from 'src/bot/intent/intent-turn';
import {
  PERSONAL_CHAT_AT_KEY,
  PERSONAL_CHAT_TEXT_KEY,
} from 'src/bot/router/chat-situation';
import {
  PINNED_MEMORY_KEY,
  freshPinnedEntries,
} from 'src/bot/conversation/pinned-memory';

export interface BuiltContext {
  block: string | null;
  tokenEstimate: number;
}

const EXCLUDED = new Set([
  FACTS_KEY,
  IMAGE_WARNING_KEY,
  'retryCount',
  'imageVerified',
  'lastImageAnalysis',
  'processingAt',
  'lockedBy',
  'lastImageDetails',
  'memoriaAcciones',
  PINNED_MEMORY_KEY,
  'resumenHasta',
  'botPausedUntil',
  'botPauseReason',
  'aiFallbackAt',
  'abuseNoticeAt',
  'abuseAt',
  'spamNotifiedAt',
  'activeFlow',
  'taskDoneAt',
  'optedOutAt',
  'handoffAt',
  'handoffReason',
  'handoffClaimedFor',
  'stalledAfter',
  'failureStreaks',
  'closedAt',
  'aiFallbackNotified',
  PERSONAL_CHAT_AT_KEY,
  PERSONAL_CHAT_TEXT_KEY,
  AWAITING_TEAM_KEY,
  AWAITING_ADVICE_KEY,
  PHOTO_REQUESTED_KEY,
  TEAM_ANSWER_KEY,
  SILENT_RESUME_KEY,
]);

export const MAX_SUMMARY_CHARS = 1500;
export const MAX_ACTION_MEMORY_CHARS = 2400;

const PRIORITY_KEYS = [
  'currentStep',
  'lastIntent',
  'clientName',
  'clientEmail',
  'orderStatus',
  'appointmentDate',
  'pendingAction',
  'collectedData',
];

@Injectable()
export class ContextBuilder {
  build(context: ConversationContext, summary: string | null): BuiltContext {
    const parts: string[] = [];

    if (summary?.trim()) {
      parts.push(
        `Resumen de la conversación anterior (objetivo y acuerdos):\n${this.limitSummary(summary.trim())}`,
      );
    }

    const pinned = this.buildPinnedMemory(context);
    if (pinned) parts.push(pinned);

    const actions = this.buildActionMemory(context);
    if (actions) parts.push(actions);

    const facts = renderFacts(context[FACTS_KEY]);
    if (facts) parts.push(facts);

    const contextLine = this.buildContextLine(context);
    if (contextLine) {
      parts.push(`Contexto: ${contextLine}`);
    }

    const block = parts.length > 0 ? parts.join('\n') : null;

    const tokenEstimate = block ? Math.ceil(block.length / 4) : 0;

    return { block, tokenEstimate };
  }

  /**
   * Resultados reales de las herramientas ya usadas en esta conversación
   * (horarios consultados, reserva creada con su id, etc.). Evita que el
   * modelo vuelva a preguntar o invente datos que ya obtuvo.
   */
  private buildActionMemory(context: ConversationContext): string | null {
    const entries = Array.isArray(context.memoriaAcciones)
      ? (context.memoriaAcciones as Array<Record<string, string>>)
      : [];
    if (entries.length === 0) return null;

    const all = entries.map(
      (e) =>
        `- [${e.en}] ${e.herramienta}(${e.parametros}) → ${e.estado}: ${e.resultado}`,
    );
    const lines: string[] = [];
    let used = 0;
    for (const line of [...all].reverse()) {
      if (lines.length > 0 && used + line.length > MAX_ACTION_MEMORY_CHARS)
        break;
      lines.unshift(line);
      used += line.length + 1;
    }
    return `Acciones ya realizadas en esta conversación (resultados reales, del más antiguo al más reciente):\n${lines.join('\n')}`;
  }

  private buildPinnedMemory(context: ConversationContext): string | null {
    const entries = freshPinnedEntries(context[PINNED_MEMORY_KEY]).sort(
      (a, b) => a.en.localeCompare(b.en),
    );
    if (entries.length === 0) return null;
    const lines = entries.map(
      (e) => `- [${e.en}] ${e.herramienta} → ${e.resultado}`,
    );
    return `Datos vigentes de esta conversación (último resultado real de consultas clave; ya los tienes: no se los vuelvas a pedir al cliente ni repitas la consulta; si una acción posterior los cambió, vale lo más reciente):
${lines.join('\n')}`;
  }

  private limitSummary(summary: string): string {
    return summary.length > MAX_SUMMARY_CHARS
      ? `…${summary.slice(-MAX_SUMMARY_CHARS)}`
      : summary;
  }

  private buildContextLine(context: ConversationContext): string | null {
    const lines: string[] = [];
    const prioritySet = new Set(PRIORITY_KEYS);

    for (const key of PRIORITY_KEYS) {
      const v = (context as Record<string, unknown>)[key];
      if (v != null && v !== '') lines.push(`${key}=${this.compact(v)}`);
    }

    for (const [k, v] of Object.entries(context)) {
      if (
        EXCLUDED.has(k) ||
        k.startsWith(FIRED_AT_PREFIX) ||
        prioritySet.has(k) ||
        v == null ||
        v === ''
      )
        continue;
      lines.push(`${k}=${this.compact(v)}`);
    }

    if (lines.length === 0) return null;

    const joined = lines.join(', ');
    return joined.length > 600 ? joined.slice(0, 600) + '…' : joined;
  }

  private compact(value: unknown): string {
    if (typeof value === 'string') return value.slice(0, 80);
    if (typeof value === 'number' || typeof value === 'boolean')
      return String(value);
    if (Array.isArray(value))
      return value
        .slice(0, 3)
        .map((v) => this.compact(v))
        .join('|');
    if (typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>)
        .slice(0, 3)
        .map(([k, v]) => `${k}:${this.compact(v)}`)
        .join(';');
    }
    if (value === null || value === undefined) return String(value);
    return (value as { toString(): string }).toString().slice(0, 80);
  }
}
