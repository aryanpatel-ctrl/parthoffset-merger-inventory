import { useEffect, useState } from "react";
import { API_BASE_URL } from "../config/constants";
import { buildHeaders } from "../api/client";

const photoUrl = import.meta.env.VITE_PHOTO_URL;

/** An upload (files/<id>) read with the sign-in, as an address an <img> can show; null when it can't be read */
export const fetchStoredFile = async (path) => {
  const res = await fetch(`${API_BASE_URL.replace(/\/compat\/admin$/, "/admin")}/${path}`, { headers: buildHeaders() });
  return res.ok ? URL.createObjectURL(await res.blob()) : null;
};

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
        const url = await fetchStoredFile(path);
        if (url && !gone) setLoaded((prev) => ({ ...prev, [path]: url }));
      } catch { /* the placeholder stays */ }
    })();
    return () => { gone = true; };
  }, [path, isUpload, loaded]);

  if (!path) return "";
  if (isUpload) return loaded[path] || "";
  return /^https?:/i.test(path) ? path : `${photoUrl}/${path}`;
};
