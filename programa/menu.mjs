// Menu do botão direito, montado a partir do que está embaixo do mouse. Sem Electron aqui, para dar para testar.

export const opensOutside = (url) => /^(https?|mailto):/i.test(url ?? "");

/** `params` é o que o evento "context-menu" do Electron informa. Devolve [] quando não há nada útil a oferecer. */
export function menuFor(params, actions) {
  const { editFlags: can, isEditable, selectionText = "", linkURL, mediaType, misspelledWord, dictionarySuggestions = [] } = params;
  const groups = [];
  if (isEditable && misspelledWord) {
    groups.push(dictionarySuggestions.length
      ? dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => actions.correct(word) }))
      : [{ label: "Sem sugestões", enabled: false }]);
  }
  if (opensOutside(linkURL)) {
    groups.push([
      { label: "Abrir no navegador", click: () => actions.open(linkURL) },
      { label: "Copiar endereço", click: () => actions.copy(linkURL) },
    ]);
  }
  if (mediaType === "image") groups.push([{ label: "Copiar imagem", click: () => actions.copyImage(params.x, params.y) }]);
  if (isEditable) {
    groups.push(
      [{ label: "Desfazer", role: "undo", enabled: can.canUndo }, { label: "Refazer", role: "redo", enabled: can.canRedo }],
      [
        { label: "Recortar", role: "cut", enabled: can.canCut },
        { label: "Copiar", role: "copy", enabled: can.canCopy },
        { label: "Colar", role: "paste", enabled: can.canPaste },
      ],
      [{ label: "Selecionar tudo", role: "selectAll", enabled: can.canSelectAll }],
    );
  } else if (selectionText.trim()) groups.push([{ label: "Copiar", role: "copy" }]);
  return groups.flatMap((group, i) => (i ? [{ type: "separator" }, ...group] : group));
}
