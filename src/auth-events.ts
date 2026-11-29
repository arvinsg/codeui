export const AUTH_REQUIRED_EVENT = 'arvin-auth-required';
export const notifyAuthenticationRequired = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
};
