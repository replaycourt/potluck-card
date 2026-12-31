export type SceneName = 'page' | 'phone';

// The clock of the picture, in seconds: when each one comes up, jumps, and when the card touches the terminal.
export const TAP = 3.5, END = 5.5;
export const UP: Record<SceneName, Record<string, number>> = {
  page: { row3: 0.1, row2: 0.27, row1: 0.44, 'teacher-left': 0.6, pot: 0.66, terminal: 0.76, weber: 0.88 },
  phone: { row4: 0.1, row3: 0.23, row2: 0.36, row1: 0.49, 'teacher-left': 0.62, pot: 0.68, terminal: 0.78, weber: 0.9 },
};
export const JUMP: Record<string, number> = { row1: 3.8, row2: 3.88, row3: 3.96, row4: 4.04, 'teacher-left': 3.86 };
