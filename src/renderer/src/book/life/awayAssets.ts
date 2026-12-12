// Only a key-to-bundled-file lookup. Main owns place, time, crop and lighting selection.
const files = import.meta.glob('../../assets/character/taozi/away/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
export const AWAY_ART_KEYS = Object.keys(files).map(path => path.split('/').at(-1)!.slice(0, -4))
export const awaySceneSrc = (key: string): string | undefined => files[`../../assets/character/taozi/away/${key}.png`]
