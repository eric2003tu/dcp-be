/**
 * Lowercase words joined by hyphens, without accents: the stable part of an id
 * made from a name (a created privilege's key, a created role's id).
 */
export const slug = (text: string, max = 48) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max)
    .replace(/-$/, '');
