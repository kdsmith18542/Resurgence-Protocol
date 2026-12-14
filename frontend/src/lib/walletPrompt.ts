/**
 * Pages are readable without a wallet. When a visitor presses an action that needs one
 * (Stake, Claim, Vote), the page calls requestWalletConnect() and the app shell opens the
 * wallet picker, so every page doesn't need its own copy of the modal.
 */
export const WALLET_PROMPT_EVENT = 'resurgence:connect-wallet';

export function requestWalletConnect() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(WALLET_PROMPT_EVENT));
  }
}
