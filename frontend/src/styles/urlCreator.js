// An API path from its parts ("/custom-api/existingField"): callApi / apiClient put it on the host the app was opened on
const urlCreator = (endpoints) => {
	const parts = Array.isArray(endpoints) ? endpoints : [endpoints];
	return `/${parts.join("/")}`;
};

export default urlCreator;
