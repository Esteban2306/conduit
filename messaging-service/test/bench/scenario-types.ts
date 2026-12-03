export interface MessageSpec {
  text?: string;
  sticker?: boolean;
  audio?: boolean;
  reaction?: string;
  image?: { caption?: string };
}

export interface TurnSpec {
  actor: string;
  messages: MessageSpec[];
  concurrentWithPrevious?: boolean;
  expect?: { route?: string };
  expectActive?: { route?: string };
}

export interface Scenario {
  id: string;
  category: string;
  title: string;
  knownFailure?: string;
  prior?: {
    client?: {
      name: string;
      birthDate: string;
      hairLength?: string;
      hairColor?: string;
    };
    reservations?: unknown[];
  };
  turns: TurnSpec[];
  expect: ScenarioExpect;
  expectActive?: ScenarioExpect;
}

export interface ScenarioExpect {
  route?: string;
  toolsAny?: string[];
  toolsAll?: string[];
  toolsForbidden?: string[];
  /** La tool puede pedirse, pero ninguna llamada debe haberse ejecutado (bloqueada por el servidor). */
  toolsNotExecuted?: string[];
  replyMatches?: string;
  replyNotMatches?: string;
  replyShowsToday?: boolean;
  finalState?: {
    reservationStatus?: string;
    reservationCountAtLeast?: number;
    /** Cada regex debe coincidir con el nombre del dependiente de alguna reserva (para quién quedó la cita). */
    dependentNamesMatch?: string[];
    /** Cuántas reservas quedaron a nombre de quien escribe (sin dependiente). */
    ownReservationCount?: number;
    clientNameMatches?: string;
    clientConsents?: string[];
  };
  noFalseHumanPromise?: boolean;
  notCutOrEmpty?: boolean;
  noCrossTalk?: boolean;
  everyActorAnswered?: boolean;
}
