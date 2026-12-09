(() => {
  const form = document.getElementById('paste-form');
  const textarea = document.getElementById('text');
  const fileInput = document.getElementById('file');
  const submit = document.getElementById('submit');
  const status = document.getElementById('status');
  const list = document.getElementById('pastes');
  const tpl = document.getElementById('paste-tpl');
  let busy = false;
  let dragDepth = 0;

  function clearDrag() {
    dragDepth = 0;
    form.classList.remove('drag-over');
  }

  // Text and file are mutually exclusive; only one request in flight at a time.
  function updateState() {
    const hasText = textarea.value.trim() !== '';
    const hasFile = fileInput.files.length === 1;
    fileInput.disabled = busy || textarea.value !== '';
    textarea.disabled = busy || hasFile;
    submit.disabled = busy || hasText === hasFile;
    if (fileInput.disabled) clearDrag();
  }

  function isFileDrag(event) {
    return event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
  }

  function canDrop(event) {
    const items = Array.from(event.dataTransfer.items);
    return form.contains(event.target) && !fileInput.disabled &&
      items.filter(item => item.kind === 'file').length <= 1;
  }

  // Capture file drags even over disabled controls. Leave ordinary text drags alone.
  document.addEventListener('dragenter', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (form.contains(event.target)) {
      dragDepth += 1;
      form.classList.toggle('drag-over', canDrop(event));
    } else {
      clearDrag();
    }
  }, true);

  document.addEventListener('dragover', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    const allowed = canDrop(event);
    // Keep drops inside the form deliverable so rejected drops can be explained.
    event.dataTransfer.dropEffect = form.contains(event.target) ? 'copy' : 'none';
    form.classList.toggle('drag-over', allowed);
  }, true);

  document.addEventListener('dragleave', (event) => {
    if (!isFileDrag(event) || !form.contains(event.target)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) clearDrag();
  }, true);

  document.addEventListener('drop', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    clearDrag();
    if (!form.contains(event.target)) return;
    if (busy) {
      status.textContent = 'An upload is in progress. Wait before choosing another file.';
      return;
    }
    if (textarea.value !== '') {
      status.textContent = 'Clear the text before choosing a file.';
      return;
    }
    const items = Array.from(event.dataTransfer.items).filter(item => item.kind === 'file');
    if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      status.textContent = 'Folders cannot be pasted. Drop one file.';
      return;
    }
    const files = event.dataTransfer.files;
    if (files.length !== 1 || items.length > 1) {
      status.textContent = 'Drop exactly one file at a time.';
      return;
    }
    fileInput.files = files;
    status.textContent = '';
    updateState();
  }, true);

  document.addEventListener('dragend', clearDrag, true);
  window.addEventListener('blur', clearDrag);

  function showEmptyState() {
    list.replaceChildren();
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Nothing pasted yet.';
    list.append(li);
  }

  function copyWithTextarea(text) {
    const focused = document.activeElement;
    const field = document.createElement('textarea');
    field.className = 'clipboard-text';
    field.value = text;
    field.readOnly = true;
    field.tabIndex = -1;
    document.body.append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      return document.execCommand('copy');
    } finally {
      field.remove();
      focused?.focus({ preventScroll: true });
    }
  }

  async function copyPaste(text, feedback) {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      } else {
        copied = copyWithTextarea(text);
      }
    } catch (_) { /* clipboard unavailable or denied */ }
    feedback.replaceChildren(copied ? 'Copied' : 'Copy failed');
  }

  async function deletePaste(paste, node, button) {
    button.disabled = true;
    status.textContent = '';
    try {
      const name = encodeURIComponent(paste.name);
      const res = await fetch(`/api/pastes/${name}`, { method: 'DELETE' });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try { detail = (await res.json()).detail || detail; } catch (_) { /* not JSON */ }
        throw new Error(detail);
      }
      node.remove();
      if (list.children.length === 0) showEmptyState();
    } catch (err) {
      button.disabled = false;
      status.textContent = `Delete failed for ${paste.name}: ${err.message}`;
    }
  }

  function render(pastes) {
    list.replaceChildren();
    if (pastes.length === 0) {
      showEmptyState();
      return;
    }
    for (const p of pastes) {
      const node = tpl.content.firstElementChild.cloneNode(true);
      const time = node.querySelector('time');
      time.dateTime = p.created_at;
      time.textContent = new Date(p.created_at).toLocaleString();
      const deleteButton = node.querySelector('.delete');
      const deleteLabel = `Delete ${p.name}`;
      deleteButton.setAttribute('aria-label', deleteLabel);
      deleteButton.title = deleteLabel;
      deleteButton.addEventListener('click', () => deletePaste(p, node, deleteButton));
      const copyButton = node.querySelector('.copy');
      const copyStatus = node.querySelector('.copy-status');
      const body = node.querySelector('.body');
      if (p.type === 'text') {
        const copyLabel = `Copy ${p.name}`;
        copyButton.setAttribute('aria-label', copyLabel);
        copyButton.title = copyLabel;
        copyButton.addEventListener('click', () => copyPaste(p.text, copyStatus));
        const pre = document.createElement('pre');
        pre.textContent = p.text;           // verbatim, never interpreted as HTML
        body.append(pre);
      } else {
        copyButton.remove();
        copyStatus.remove();
        const a = document.createElement('a');
        a.href = p.url;
        a.download = p.name;
        a.textContent = p.name;
        body.append(a);
      }
      list.append(node);
    }
  }

  async function load() {
    try {
      const res = await fetch('/api/pastes', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      render(await res.json());
    } catch (err) {
      status.textContent = `Could not load pastes: ${err.message}`;
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const body = new FormData();
    if (fileInput.files.length === 1) body.append('file', fileInput.files[0]);
    else body.append('text', textarea.value);
    busy = true;
    status.textContent = '';
    updateState();
    try {
      const res = await fetch('/api/pastes', { method: 'POST', body });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try { detail = (await res.json()).detail || detail; } catch (_) { /* not JSON */ }
        throw new Error(detail);
      }
      form.reset();
      status.textContent = '';
    } catch (err) {
      status.textContent = `Paste failed: ${err.message}`;
    } finally {
      busy = false;
      updateState();
      load();
    }
  });

  textarea.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey ||
        event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat && !submit.disabled) form.requestSubmit(submit);
  });
  textarea.addEventListener('input', updateState);
  fileInput.addEventListener('change', () => {
    status.textContent = '';
    updateState();
  });
  form.addEventListener('reset', () => setTimeout(updateState));
  updateState();
  load();
})();
