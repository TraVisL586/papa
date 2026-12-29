import { PapaMark } from './PapaMark'

export function Mascot({ variant }: { variant: 'greeting' | 'avatar' }) {
  const size = variant === 'greeting' ? 76 : 30
  return (
    <span className={`mascot mascot-${variant}`}>
      <PapaMark size={size} />
    </span>
  )
}
