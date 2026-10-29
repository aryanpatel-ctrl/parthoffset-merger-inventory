import React from 'react';
import { View, Text, Image } from '@react-pdf/renderer';
import { styles } from './PDFStyles';

export const PDFHeader = ({ logoUrl, versionNumber }) => {
  return (
    <View style={styles.header}>
      <View style={styles.logoContainer}>
        {logoUrl && <Image src={logoUrl} style={styles.logo} />}
      </View>
      <View style={styles.statusBlock}>
        <Text style={styles.statusLabel}>STATUS</Text>
        <Text style={styles.statusVal}>Version {versionNumber}</Text>
      </View>
    </View>
  );
};

