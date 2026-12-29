// Подставная коллекция для тестов: понимает только те условия, которые нужны боту
const read = (document: any, path: string) =>
  path.split(".").reduce((value, key) => value?.[key], document);
const plain = (value: any) =>
  value instanceof Date ? value.getTime() : value?.toString?.() ?? value;
const OPERATORS: Record<string, (value: any, wanted: any) => boolean> = {
  $gt: (value, wanted) => plain(value) > plain(wanted),
  $gte: (value, wanted) => plain(value) >= plain(wanted),
  $lt: (value, wanted) => plain(value) < plain(wanted),
  $lte: (value, wanted) => plain(value) <= plain(wanted),
  $ne: (value, wanted) => plain(value) !== plain(wanted),
  $exists: (value, wanted) => (value !== undefined) === wanted,
};

export function matches(document: any, filter: any): boolean {
  return Object.entries<any>(filter).every(([path, wanted]) => {
    if (path === "$and") {
      return wanted.every((variant: any) => matches(document, variant));
    }
    if (path === "$or") {
      return wanted.some((variant: any) => matches(document, variant));
    }
    const value = read(document, path);
    if (wanted instanceof RegExp) {
      return wanted.test(value ?? "");
    }
    const operators = Object.keys(wanted ?? {}).filter((key) =>
      key.startsWith("$"),
    );
    return operators.length > 0
      ? operators.every((key) => OPERATORS[key](value, wanted[key]))
      : plain(value) === plain(wanted);
  });
}

// Документы с правками по условию: ровно те действия, которыми бот меняет долгую память.
// failure: база не отвечает
export function fakeDocuments() {
  const documents = new Map<number, any>();
  const state: { failure?: Error } = {};
  const query = (result: () => any) => {
    const run = async () => {
      if (state.failure) {
        throw state.failure;
      }
      return structuredClone(result());
    };
    const chain: any = { lean: () => chain, orFail: () => chain };
    // eslint-disable-next-line unicorn/no-thenable
    chain.then = (resolve: any, reject: any) => run().then(resolve, reject);
    return chain;
  };
  const findOneAndUpdate = (filter: any, update: any, options: any = {}) =>
    query(() => {
      const { _id: id, "notes.number": wanted } = filter;
      let document = documents.get(id);
      if (!document && options.upsert) {
        document = { _id: id, version: 0, lastNumber: 0, notes: [] };
        documents.set(id, document);
      }
      const isWanted = (number: number) =>
        wanted?.$in ? wanted.$in.includes(number) : number === wanted;
      const limit = Object.keys(filter).find((key) => /^notes\.\d+$/.test(key));
      if (
        !document ||
        (wanted !== undefined &&
          !document.notes.some(({ number }: any) => isWanted(number))) ||
        (limit && document.notes[Number(limit.split(".")[1])])
      ) {
        return null;
      }
      const before = structuredClone(document);
      for (const [key, step] of Object.entries<number>(update.$inc ?? {})) {
        document[key] += step;
      }
      if (update.$push) {
        document.notes.push(update.$push.notes);
      }
      if (update.$pull) {
        document.notes = document.notes.filter(
          ({ number }: any) => !update.$pull.notes.number.$in.includes(number),
        );
      }
      if (update.$set) {
        const index = document.notes.findIndex(({ number }: any) =>
          isWanted(number),
        );
        document.notes[index] = update.$set["notes.$"];
      }
      return options.new ? document : before;
    });
  return {
    documents,
    state,
    findById: (id: number) => query(() => documents.get(id) ?? null),
    findOneAndUpdate,
  };
}

export function fakeFind(documents: any[]) {
  return (filter: any) => {
    let found = documents.filter((document) => matches(document, filter));
    const query: any = {
      sort: (order: Record<string, 1 | -1>) => {
        const compare = (a: any, b: any) => {
          if (a === b) {
            return 0;
          }
          return a > b ? 1 : -1;
        };
        found = [...found].sort((a, b) =>
          Object.entries(order).reduce(
            (result, [path, direction]) =>
              result ||
              direction * compare(plain(read(a, path)), plain(read(b, path))),
            0,
          ),
        );
        return query;
      },
      limit: (count: number) => {
        found = found.slice(0, count);
        return query;
      },
      lean: async () => found,
      // Запрос без lean тоже можно ждать, как в mongoose
      // eslint-disable-next-line unicorn/no-thenable
      then: (resolve: any, reject: any) =>
        Promise.resolve(found).then(resolve, reject),
    };
    return query;
  };
}
