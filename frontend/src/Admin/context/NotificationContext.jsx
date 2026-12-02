import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from "react";
import { useUser } from "./UserContext";
import apiClient from "../../api/client";

const NotificationContext = createContext();

export const NotificationProvider = ({ children }) => {
  const { user } = useUser();
  const [unreadNotifications, setUnreadNotifications] = useState([]);
  const fetchUnreadNotifications = useCallback(async () => {
    if (!user) {
      setUnreadNotifications([]);
      return;
    }

    try {
      const json = await apiClient.get("/notification?unreadOnly=true");

      if (json?.status && Array.isArray(json.data)) {
        setUnreadNotifications(json.data);
      } else {
        setUnreadNotifications([]);
      }
    } catch (err) {
      console.error("Failed to fetch unread notifications", err);
      setUnreadNotifications([]);
    }
  }, [user]);

  useEffect(() => {
    fetchUnreadNotifications();
  }, [fetchUnreadNotifications]);

  // Through the API client (it throws on a refusal): the bell changes only when the server took it
  const markNotificationRead = useCallback(async (id) => {
    try {
      await apiClient.patch(`/notification/${id}/read`, {});
      setUnreadNotifications((prev) => prev.filter((notif) => notif._id !== id));
      return true;
    } catch (err) {
      console.error("Failed to mark notification as read", err);
      return false;
    }
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    try {
      await apiClient.patch("/notification/read-all", {});
      setUnreadNotifications([]);
      return true;
    } catch (err) {
      console.error("Failed to mark all notifications as read", err);
      return false;
    }
  }, []);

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
