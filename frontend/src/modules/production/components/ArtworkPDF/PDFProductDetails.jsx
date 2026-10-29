import React from 'react';
import { View, Text } from '@react-pdf/renderer';
import { styles } from './PDFStyles';

export const PDFProductDetails = ({ product }) => {
  return (
    <View style={{ backgroundColor: '#ffffff' }}>
      {/* Product */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBox56}>
          <Text style={styles.labelText}>Product</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.jobName || "-"}</Text>
        </View>
      </View>

      {/* Client */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBox56}>
          <Text style={styles.labelText}>Client</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.clientName || "-"}</Text>
        </View>
      </View>

      {/* Date */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBox56}>
          <Text style={styles.labelText}>Date</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.date || "-"}</Text>
        </View>
      </View>

      {/* Size */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBox56}>
          <Text style={styles.labelText}>Size</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.size ? `${product.size} mm` : "-"}</Text>
        </View>
      </View>

      {/* Artwork No. */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBoxMed}>
          <Text style={styles.labelText}>Artwork No.</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.designCode || "-"}</Text>
        </View>
      </View>

      {/* Paper & GSM */}
      <View style={styles.rowSolid}>
        <View style={styles.labelBoxMed}>
          <Text style={styles.labelText}>Paper & GSM</Text>
        </View>
        <View style={styles.valBox}>
          <Text style={styles.valText}>{product?.paper || "-"} {product?.gsm || ""}</Text>
        </View>
      </View>
    </View>
  );
};
