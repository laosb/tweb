import type {JSX} from 'solid-js';
import type {IdentityActions, IdentityView} from '@lib/blah/identity';

export type SuccessionSectionProps = {
  identity: IdentityView,
  action: IdentityActions,
  onIdentity: (identity: IdentityView) => void
};

/** Blah Identity's offer to replace a legacy identity's keys, shown above its details. Empty until succession lands. */
export default function SuccessionSection(_props: SuccessionSectionProps): JSX.Element {
  return null;
}
