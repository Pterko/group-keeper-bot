// Новых картинок в сутки: на человека, на чат и на весь бот. Их рисуем дома, служба там
// принимает не больше 200 в сутки от dev и прода вместе
export const PICTURE_LIMITS = { person: 30, chat: 80, bot: 180 };

// Правки фото считаются отдельно: их делает только Cloudflare
export const EDIT_LIMITS = { person: 10, chat: 30, bot: 80 };

// Столько примерно выходит бесплатно на весь аккаунт Cloudflare, на dev и прод вместе
export const FREE_PICTURES = 95;
