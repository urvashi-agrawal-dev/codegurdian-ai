interface User {
  id: number;
  name: string;
  email: string;
}

export function createUser(name: string): User {
  return { id: "42", name, email: `${name}@example.com` };
}

export function guestUser(): User {
  return { id: 0, name: 'Guest' };
}

export function displayName(user: User): string {
  return user.name.toUpperCase();
}
