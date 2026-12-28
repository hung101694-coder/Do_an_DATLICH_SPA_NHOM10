import React, { createContext, useContext, useEffect, useState } from 'react';
import { apiFetch, getStoredToken, getStoredUser, setStoredAuth } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => getStoredUser());
  const [loading, setLoading] = useState(Boolean(getStoredToken()));

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener('senviet:unauthorized', onUnauthorized);
    return () => window.removeEventListener('senviet:unauthorized', onUnauthorized);
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setLoading(false);
      return;
    }
    apiFetch('/auth/me')
      .then((data) => {
        setUser(data.user);
        setStoredAuth(token, data.user);
      })
      .catch(() => {
        setStoredAuth(null, null);
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  async function login(email, password) {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });
    setStoredAuth(data.token, data.user);
    setUser(data.user);
    return data.user;
  }

  async function register(payload) {
    const data = await apiFetch('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    setStoredAuth(data.token, data.user);
    setUser(data.user);
    return data.user;
  }

  function logout() {
    setStoredAuth(null, null);
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
