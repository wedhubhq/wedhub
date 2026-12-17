chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.url || !tab.url.startsWith("http")) return;

  const targetUrl =
    "https://music.wedhubhq.com/?quick_add=" +
    encodeURIComponent(tab.url) +
    "&quick_title=" +
    encodeURIComponent(tab.title || "");

  const currentWin = await chrome.windows.getCurrent();
  const width = Math.min(1100, (currentWin.width || 1200) - 80);
  const height = Math.min(820, (currentWin.height || 860) - 60);
  const left = Math.round((currentWin.left || 0) + ((currentWin.width || width) - width) / 2);
  const top = Math.round((currentWin.top || 0) + ((currentWin.height || height) - height) / 2);

  chrome.windows.create({
    url: targetUrl,
    type: "popup",
    width,
    height,
    left,
    top,
    focused: true
  });
});
