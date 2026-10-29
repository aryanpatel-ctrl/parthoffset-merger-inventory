import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from "react";
import { useUser } from "./UserContext";

const NotificationContext = createContext();

export const NotificationProvider = ({ children }) => {
  const { user } = useUser();
  const [unreadNotifications, setUnreadNotifications] = useState([]);
  const serverUrl = import.meta.env.VITE_SERVER_URL;

  const fetchUnreadNotifications = useCallback(async () => {
    if (!user) {
      setUnreadNotifications([]);
      return;
    }

    try {
      const token = localStorage.getItem("admin_accessToken");
      const headers = { Authorization: `Bearer ${token}` };
      const res = await fetch(`${serverUrl}/notification?unreadOnly=true`, { headers });
      const json = await res.json();

      if (json.status && Array.isArray(json.data)) {
        setUnreadNotifications(json.data);
      } else {
        setUnreadNotifications([]);
      }
    } catch (err) {
      console.error("Failed to fetch unread notifications", err);
      setUnreadNotifications([]);
    }
  }, [user, serverUrl]);

  useEffect(() => {
    fetchUnreadNotifications();
  }, [fetchUnreadNotifications]);

  const markNotificationRead = useCallback(
    async (id) => {
      try {
        const token = localStorage.getItem("admin_accessToken");
        await fetch(`${serverUrl}/notification/${id}/read`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        setUnreadNotifications((prev) => prev.filter((notif) => notif._id !== id));
        return true;
      } catch (err) {
        console.error("Failed to mark notification as read", err);
        return false;
      }
    },
    [serverUrl]
  );

  const markAllNotificationsRead = useCallback(async () => {
    try {
      const token = localStorage.getItem("admin_accessToken");
      await fetch(`${serverUrl}/notification/read-all`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      setUnreadNotifications([]);
      return true;
    } catch (err) {
      console.error("Failed to mark all notifications as read", err);
      return false;
    }
  }, [serverUrl]);

  const value = useMemo(
    () => ({
      unreadNotifications,
      unreadCount: unreadNotifications.length,
      refreshUnreadNotifications: fetchUnreadNotifications,
      markNotificationRead,
      markAllNotificationsRead,
    }),
    [unreadNotifications, fetchUnreadNotifications, markNotificationRead, markAllNotificationsRead]
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => useContext(NotificationContext);
