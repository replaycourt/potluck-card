// What the example families of the demo are called. The names are made up, short, and the same in both languages.

/** At least as many as a trip has room for, so that there is always one that nobody has. */
export const FIRST_NAMES = [
  'Mark', 'Emil', 'Mia', 'Paul', 'Lena', 'Noah', 'Emma', 'Ben', 'Clara', 'Finn', 'Nora', 'Max',
  'Ella', 'Tom', 'Ida', 'Amir', 'Zoe', 'Jonas', 'Anna', 'Luis', 'Sara', 'Oskar', 'Aylin', 'David',
  'Theo', 'Julia', 'Felix', 'Maya', 'Anton', 'Rosa', 'Hugo', 'Eva', 'Samuel', 'Mila', 'Jakob', 'Alma',
  'Simon', 'Greta', 'Elias', 'Frida', 'Adam', 'Marie', 'Yusuf', 'Hanna',
];

/** The first of them that nobody on the trip has. */
export function freeName(members: { name: string }[]): string {
  const taken = new Set(members.map((m) => m.name.toLowerCase()));
  return FIRST_NAMES.find((name) => !taken.has(name.toLowerCase()))!;
}
