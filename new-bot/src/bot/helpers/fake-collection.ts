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
