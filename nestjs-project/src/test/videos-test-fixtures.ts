import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';

export interface ChannelOwner {
  user: User;
  channel: Channel;
}

/** Persists a confirmed user with a channel, ready to own videos. */
export async function createChannelOwner(
  dataSource: DataSource,
): Promise<ChannelOwner> {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  const user = await dataSource.getRepository(User).save({
    email: `owner_${suffix}@example.com`,
    password: 'hashed',
    is_confirmed: true,
  });
  const channel = await dataSource.getRepository(Channel).save({
    name: `owner_${suffix}`,
    nickname: `owner_${suffix}`,
    user_id: user.id,
  });
  return { user, channel };
}

/** Persists a user without a channel. */
export async function createUserWithoutChannel(
  dataSource: DataSource,
): Promise<User> {
  return dataSource.getRepository(User).save({
    email: `nochannel_${randomUUID()}@example.com`,
    password: 'hashed',
    is_confirmed: true,
  });
}
