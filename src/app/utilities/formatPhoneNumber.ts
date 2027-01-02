/** Strips separators and the trunk "0" after +49 before persisting. */
const formatPhoneNumber = (phoneNumber?: string | null) => {
  if (!phoneNumber) {
    return phoneNumber;
  }

  const cleaned = phoneNumber.replace(/[\s()-]/g, '');

  if (/^\+490\d+$/.test(cleaned)) {
    return cleaned.replace(/^\+490/, '+49');
  }

  return cleaned;
};

export default formatPhoneNumber;
