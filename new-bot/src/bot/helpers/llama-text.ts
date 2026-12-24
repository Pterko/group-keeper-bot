function removeLastUncompletedSentence(text: string): string {
  const sentences = text.match(/[^\n!.?]+[\n!.?]+/g) || [];
  const lastCompletedSentenceIndex = sentences.length - 1;

  if (lastCompletedSentenceIndex < 0) {
    return "";
  }

  const lastSentence = sentences[lastCompletedSentenceIndex];
  const lastSentenceStartPosition = text.lastIndexOf(lastSentence);

  return text.slice(0, lastSentenceStartPosition + lastSentence.length);
}

export function trimAnswer(
  answer: string,
  doneReason: string | undefined,
  maxLength: number,
): string {
  let final = answer.trim();
  // При обрыве по лимиту токенов последнее предложение почти наверняка не закончено.
  if (doneReason === "length") {
    final = (removeLastUncompletedSentence(final) || final).trim();
  }
  if (final.length > maxLength) {
    // Не оставляем половину эмодзи на месте разреза
    const sliced = final.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
    final = (removeLastUncompletedSentence(sliced) || sliced).trim();
  }
  return final;
}

// Какие сообщения чата дописать в диалог с моделью: после прошлого вопроса и до нынешнего.
// Свои ответы бота в начатом диалоге уже есть. afterId 0 значит «диалога ещё нет».
export function isNewForDialog(
  message: { id: number; isOwn: boolean },
  { afterId, beforeId }: { afterId: number; beforeId: number },
): boolean {
  if (message.id >= beforeId) {
    return false;
  }
  return afterId === 0 || (message.id > afterId && !message.isOwn);
}
