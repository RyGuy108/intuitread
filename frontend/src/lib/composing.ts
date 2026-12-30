/**
 * Whether a key is part of writing a word with an input method, as in Chinese, Japanese or Korean.
 * Enter then accepts the word; it does not send it. Safari says so only with the key code.
 */
export const isComposing = (event: React.KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;
