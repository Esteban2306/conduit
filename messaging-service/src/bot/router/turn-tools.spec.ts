import {
  AUTO_RECEIPT_TOOL,
  TEAM_PRICE_TOOL,
  blockedToolsForTurn,
  teamSpokeInChat,
  TurnTool,
} from './turn-tools';
import { MessageRole } from 'src/bot/conversation/types/MessageRole';

const tool = (
  name: string,
  extra: Partial<Omit<TurnTool, 'spec'>> = {},
): TurnTool => ({
  spec: { name },
  readOnly: false,
  ...extra,
});

const TOOLS = [
  tool('consultar_disponibilidad', { readOnly: true }),
  tool('consultar_cliente', { readOnly: true, pinResultInMemory: true }),
  tool('crear_reserva_whatsapp'),
  tool('pasar_a_persona', { pausesBotMinutes: 240 }),
];

describe('herramientas bloqueadas en el turno', () => {
  it('en un turno normal no bloquea nada', () => {
    expect(
      blockedToolsForTurn(TOOLS, { handoffQuiet: false, affirmsSlot: false })
        .size,
    ).toBe(0);
  });

  it('si la clienta aceptó el horario bloquea las consultas y el traspaso, no la reserva ni lo fijado en memoria', () => {
    const blocked = blockedToolsForTurn(TOOLS, {
      handoffQuiet: false,
      affirmsSlot: true,
    });
    expect([...blocked.keys()].sort()).toEqual([
      'consultar_disponibilidad',
      'pasar_a_persona',
    ]);
    expect(blocked.get('consultar_disponibilidad')).toContain(
      'crear_reserva_whatsapp',
    );
  });

  it('con el equipo atendiendo bloquea solo lo que vuelve a pasar el chat', () => {
    const blocked = blockedToolsForTurn(TOOLS, {
      handoffQuiet: true,
      affirmsSlot: false,
    });
    expect([...blocked.keys()]).toEqual(['pasar_a_persona']);
    expect(blocked.get('pasar_a_persona')).toContain('ya está atendiendo');
  });
});

describe('herramientas que exigen un contexto real del sistema', () => {
  const GATED = [tool(TEAM_PRICE_TOOL), tool(AUTO_RECEIPT_TOOL)];
  const quiet = { handoffQuiet: false, affirmsSlot: false };

  it('sin equipo ni imagen reales bloquea las dos', () => {
    const blocked = blockedToolsForTurn(GATED, quiet);
    expect([...blocked.keys()].sort()).toEqual(
      [AUTO_RECEIPT_TOOL, TEAM_PRICE_TOOL].sort(),
    );
  });

  it('con mensaje del equipo permite el precio; con imagen permite el comprobante', () => {
    expect([
      ...blockedToolsForTurn(GATED, { ...quiet, teamSpoke: true }).keys(),
    ]).toEqual([AUTO_RECEIPT_TOOL]);
    expect([
      ...blockedToolsForTurn(GATED, { ...quiet, imageAvailable: true }).keys(),
    ]).toEqual([TEAM_PRICE_TOOL]);
  });

  it('el equipo habló solo si hay marcador en el bot, respuesta guardada o espera real', () => {
    const base = {
      history: [] as { role: MessageRole; content: string }[],
      leadingBotMessages: [] as string[],
      context: {} as Record<string, unknown>,
      teamResume: false,
    };
    expect(teamSpokeInChat(base)).toBe(false);
    expect(
      teamSpokeInChat({
        ...base,
        history: [
          { role: MessageRole.USER, content: '[Persona del equipo] 10 mil' },
        ],
      }),
    ).toBe(false);
    expect(
      teamSpokeInChat({
        ...base,
        history: [
          {
            role: MessageRole.ASSISTANT,
            content: '[Persona del equipo] 10 mil',
          },
        ],
      }),
    ).toBe(true);
    expect(
      teamSpokeInChat({
        ...base,
        leadingBotMessages: ['[Persona del equipo] hola'],
      }),
    ).toBe(true);
    expect(
      teamSpokeInChat({ ...base, context: { respuestaEquipo: 'm1' } }),
    ).toBe(true);
    expect(teamSpokeInChat({ ...base, teamResume: true })).toBe(true);
  });
});
