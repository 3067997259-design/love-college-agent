// Only a canonical-souvenir-id to bundled-file lookup. Main validates hashes on registration.
const files = import.meta.glob('../../assets/character/taozi/souvenirs/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
export const SOUVENIR_ART_KEYS = Object.keys(files).map(path => path.split('/').at(-1)!.slice(0, -4))
export const builtinSouvenirSrc = (id?: string | null): string | undefined =>
  id ? files[`../../assets/character/taozi/souvenirs/${id}.png`] : undefined
