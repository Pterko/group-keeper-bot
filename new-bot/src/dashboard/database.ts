import mongoose from "mongoose";

export type OpenDatabase = () => Promise<mongoose.mongo.Db>;

// Клиент, который не смог подключиться в первый раз, остаётся сломанным навсегда, даже если
// база вернулась. Поэтому после неудачи создаём новый. Дальше связь он восстанавливает сам
export function openerOf(uri: string): {
  open: OpenDatabase;
  close: () => Promise<void>;
} {
  let opening: Promise<mongoose.mongo.MongoClient> | undefined;

  const connect = async () => {
    const client = new mongoose.mongo.MongoClient(uri, {
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 15_000,
    });
    try {
      return await client.connect();
    } catch (error) {
      opening = undefined;
      await client.close().catch(() => {});
      throw error;
    }
  };

  return {
    open: async () => {
      opening ??= connect();
      const client = await opening;
      return client.db();
    },
    close: async () => {
      const client = await opening?.catch(() => {});
      await client?.close();
    },
  };
}
