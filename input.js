// Pop-up input bar: the only Shade window that ever takes keyboard focus, and only while you type.
const t = document.getElementById('t');

t.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const text = t.value.trim();
        t.value = '';
        if (text) window.shade.submitTyped(text);
        else window.shade.closeInput();
    } else if (e.key === 'Escape') {
        window.shade.closeInput();
    }
});

window.shade.onCommand(cmd => {
    if (cmd === 'focus-input') t.focus();
});
