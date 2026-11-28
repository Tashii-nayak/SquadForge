import { transaction } from '../../db/index.js';
import { badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { emit } from '../events/emit.js';
import { usersStore } from '../users/store.js';
import { messagesStore } from './store.js';

export const messagesCommands = {
  send(fromId, { toId, body }) {
    if (toId === fromId) throw badRequest('You cannot message yourself');
    return transaction(async (tx) => {
      const sender = await usersStore.findById(fromId, tx);
      const recipient = await usersStore.findById(toId, tx);
      if (!sender) throw unauthorized('This account no longer exists, sign in again');
      if (!recipient) throw notFound('Recipient');
      const id = await messagesStore.create({ fromId, toId, body }, tx);
      await emit(tx, {
        type: 'message.received',
        actorId: fromId,
        notify: [toId],
        payload: { messageId: id },
        title: `Message from ${sender.name}`,
        body: body.slice(0, 120),
      });
      return { id };
    });
  },
};
