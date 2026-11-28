import bcrypt from 'bcryptjs';
import { conflict, unauthorized } from '../../lib/errors.js';
import { signToken } from '../../middleware/auth.js';
import { usersStore } from '../users/store.js';

const BCRYPT_ROUNDS = 10;
// Compared against when the email is unknown, so both failure paths take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

export const authCommands = {
  async register({ name, email, password }) {
    const normalised = email.toLowerCase();
    if (await usersStore.findCredentialsByEmail(normalised)) throw conflict('An account with this email already exists');
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    let userId;
    try {
      userId = await usersStore.create({ name, email: normalised, passwordHash });
    } catch (err) {
      // Two sign-ups with the same email at the same moment: the unique index decides.
      if (err?.code === '23505') throw conflict('An account with this email already exists');
      throw err;
    }
    return { token: signToken(userId), user: await usersStore.findSelf(userId) };
  },

  async login({ email, password }) {
    const found = await usersStore.findCredentialsByEmail(email.toLowerCase());
    const ok = await bcrypt.compare(password, found?.passwordHash || DUMMY_HASH);
    if (!found || !ok) throw unauthorized('Wrong email or password');
    return { token: signToken(found.id), user: await usersStore.findSelf(found.id) };
  },
};
