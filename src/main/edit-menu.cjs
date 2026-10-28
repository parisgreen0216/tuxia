function editMenuTemplate(params, hasClipboardText) {
  if (!params?.isEditable) return null;
  const flags = params.editFlags || {};
  return [
    { label: "剪切", role: "cut", enabled: Boolean(flags.canCut) },
    { label: "复制", role: "copy", enabled: Boolean(flags.canCopy) },
    { label: "粘贴", role: "paste", enabled: Boolean(flags.canPaste && hasClipboardText) },
    { type: "separator" },
    { label: "全选", role: "selectAll", enabled: Boolean(flags.canSelectAll) }
  ];
}

module.exports = { editMenuTemplate };
