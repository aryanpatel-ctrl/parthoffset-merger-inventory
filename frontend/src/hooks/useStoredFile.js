import { useEffect, useState } from "react";
import { API_BASE_URL } from "../config/constants";

const photoUrl = import.meta.env.VITE_PHOTO_URL;

/**
 * An image's address for an <img>. An upload (files/<id>) is served to its signed-in reader only, so it is fetched here
 * with the sign-in; a web address stays; anything else is an old upload under the photo address.
 */
export const useStoredFile = (path) => {
  const [loaded, setLoaded] = useState({});
  const isUpload = typeof path === "string" && path.startsWith("files/");

  useEffect(() => {
    if (!isUpload || loaded[path]) return undefined;
    let gone = false;
    (async () => {
      try {
        const res = await fetch(`${API_BASE_URL.replace(/\/compat\/admin$/, "/admin")}/${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem("admin_accessToken")}` } });
        if (res.ok && !gone) {
          const url = URL.createObjectURL(await res.blob());
          setLoaded((prev) => ({ ...prev, [path]: url }));
        }
      } catch { /* the placeholder stays */ }
    })();
    return () => { gone = true; };
  }, [path, isUpload, loaded]);

  if (!path) return "";
  if (isUpload) return loaded[path] || "";
  return /^https?:/i.test(path) ? path : `${photoUrl}/${path}`;
};
