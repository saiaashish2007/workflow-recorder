const on = document.getElementById('on') as HTMLInputElement;
void chrome.storage.local.get({ paused: false }).then((s) => { on.checked = !s.paused; });
on.onchange = () => chrome.runtime.sendMessage({ type: 'pause', paused: !on.checked });
