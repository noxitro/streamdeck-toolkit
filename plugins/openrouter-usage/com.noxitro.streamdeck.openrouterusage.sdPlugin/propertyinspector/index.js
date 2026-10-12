// Property Inspector for OpenRouter Usage

function getSettings() {
  return {
    apiKey: document.getElementById('apiKey').value,
    label: document.getElementById('label').value,
    format: document.getElementById('format').value,
    errorFmt: document.getElementById('errorFmt').value,
    interval: document.getElementById('interval').value,
  };
}

function saveSettings() {
  if (window.connectElgatoStreamDeckSocket) {
    const payload = {
      event: 'setSettings',
      context: window.uuid || 'com.noxitro.streamdeck.openrouterusage.account-a',
      payload: {
        settings: getSettings(),
      },
    };
    window.connectElgatoStreamDeckSocket(6969, 'localhost', JSON.stringify(payload), function(success) {});
  }
}

window.addEventListener('load', function() {
  document.getElementById('apiKey').addEventListener('change', saveSettings);
  document.getElementById('label').addEventListener('change', saveSettings);
  document.getElementById('format').addEventListener('change', saveSettings);
  document.getElementById('errorFmt').addEventListener('change', saveSettings);
  document.getElementById('interval').addEventListener('change', saveSettings);
});
