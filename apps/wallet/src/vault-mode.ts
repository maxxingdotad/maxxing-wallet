/**
 * How this site's wallet opens, set before anything touches the vault. Imported first by both pages of wallet.maxxing.ad (the hidden
 * frame and the wallet window), which share one wallet store: one password for every wallet on the device (the wallet core's
 * keyring, as in the browser extension), and a passkey for one-tap unlocks. A full password, so a wrong try says
 * so without making the next one wait: every try already costs the key derivation.
 */
import * as vault from "@maxxing/wallet-core/vault";

vault.useKeyring(true);
vault.useWrongTryWaits(false);
