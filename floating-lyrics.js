const root = document.documentElement;
for (const [id, initial] of [['size',26],['opacity',80]]) {
    const slider = document.getElementById(id);
    const key = 'floating-lyrics-' + id;
    slider.value = localStorage.getItem(key) ?? initial;
    const apply = () => root.style.setProperty('--' + id, id === 'size' ? slider.value + 'px' : slider.value / 100);
    slider.oninput = () => { apply(); localStorage.setItem(key, slider.value); };
    apply();
}
document.getElementById('lock').onclick = () => window.overlay.lock();
document.getElementById('close').onclick = () => window.overlay.close();
window.overlay.onText(({ line, next, accent }) => {
    document.querySelector('strong').textContent = line;
    document.querySelector('small').textContent = next;
    if (CSS.supports('color', accent)) root.style.setProperty('--accent', accent);
});
window.overlay.onLock(locked => document.body.classList.toggle('locked', locked));
