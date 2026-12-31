export function readRoomInvite() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const code = params.get('room')?.toUpperCase() ?? '';
  if (!/^[A-Z0-9]{6}$/.test(code)) return null;
  return { code, server: params.get('server') ?? '' };
}

export function roomInviteLink(code: string, server: string) {
  const link = new URL(window.location.href);
  link.hash = new URLSearchParams({ room: code, server }).toString();
  return link.href;
}

export function readChallengeInvite() {
  const username = new URLSearchParams(window.location.hash.slice(1)).get('challenge');
  return username && /^[a-zA-Z0-9_]{3,20}$/.test(username) ? username : '';
}

export function challengeInviteLink(username: string) {
  const link = new URL(window.location.href);
  link.search = '';
  link.hash = new URLSearchParams({ challenge: username }).toString();
  return link.href;
}
