const serverUrl = import.meta.env.VITE_SERVER_URL;

const urlCreator = (endpoints) => {
	const parts = Array.isArray(endpoints) ? endpoints : [endpoints];
	return `${serverUrl}/${parts.join("/")}`;
};

export default urlCreator;
