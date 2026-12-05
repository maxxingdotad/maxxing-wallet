/**
 * The extension's password rules: the wallet core's shared ones (@maxxing/wallet-core/password), with 6 or more digits allowed.
 * A wrong try never makes the next one wait.
 */
import { passwordRule, weakPassword as weak } from "@maxxing/wallet-core/password";

export const PASSWORD_RULE = passwordRule(6);
export const weakPassword = (password: string) => weak(password, 6);
