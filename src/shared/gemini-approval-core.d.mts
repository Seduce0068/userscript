export type CardKind = 'task' | 'mcp';

export interface ScannedConfirmationCard {
  kind: CardKind;
  allowBtn: HTMLElement;
  card: Element;
  allowLabel: string;
  bodyText: string;
  codeText: string;
  fingerprint: string;
}

export declare const ALLOW_LABEL: RegExp;
export declare const MCP_ALLOW_LABEL: RegExp;
export declare const DENY_LABEL: RegExp;
export declare const SETTLE_DELAY_MS: number;
export declare const MAX_ANCESTOR_DEPTH: number;
export declare const MAX_CARD_BUTTONS: number;
export declare const MAX_CARD_TEXT_LENGTH: number;
export declare const CONFIRMATION_MARKERS: string[];
export declare const MCP_CONFIRMATION_MARKERS: string[];

export declare function norm(value: string | null | undefined): string;
export declare function isConfirmationCardText(text: string, kind: CardKind): boolean;
export declare function getButtonCardKind(btn: Element): CardKind | null;
export declare function isElementVisible(el: Element, win?: Window | null): boolean;
export declare function isClickableButton(btn: Element, win?: Window | null): btn is HTMLElement;
export declare function extractNonButtonText(card: Element, buttons: Element[]): string;
export declare function extractCodeBlocksText(card: Element): string;
export declare function isValidConfirmationContainer(
  container: Element,
  allowBtn: Element,
  kind: CardKind,
  win?: Window | null
): boolean;
export declare function findConfirmationCard(
  allowBtn: Element,
  kind: CardKind,
  win?: Window | null
): Element | null;
export declare function buildCardFingerprint(
  kind: CardKind,
  bodyText: string,
  codeText?: string,
  allowLabel?: string
): string;
export declare function scanConfirmationCards(
  rootDoc?: Document | null,
  win?: Window | null
): ScannedConfirmationCard[];
