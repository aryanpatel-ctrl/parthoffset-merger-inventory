import React from 'react';
import { View, Text } from '@react-pdf/renderer';
import { styles } from './PDFStyles';

export const PDFPostPress = ({ postPress }) => {
  const commonProcesses = (postPress?.commonProcesses?.length > 0
    ? postPress.commonProcesses
    : [
        { label: "Emboss", value: postPress?.emboss || "NO" },
        { label: "Die Cut", value: postPress?.dieCutting || "NO" },
        { label: "Pesting", value: postPress?.pasting || "NO" }
      ]).filter(proc => {
        const val = String(proc?.value || "").trim().toLowerCase();
        return val !== "" && val !== "no" && val !== "none" && val !== "0" && val !== "false";
      });

  if (commonProcesses.length === 0) return null;

  return (
    <View style={{ backgroundColor: '#ffffff' }}>
      {/* Section Header */}
      <View style={styles.sectionHeaderBox}>
        <Text style={styles.sectionHeaderText}>COMMON PROCESS</Text>
      </View>

      {commonProcesses.map((proc, idx) => (
        <View
          key={proc.label}
          style={idx < commonProcesses.length - 1 ? styles.rowDashed : styles.rowSolid}
        >
          <View style={styles.labelBox56}>
            <Text style={styles.labelText}>{proc.label}</Text>
          </View>
          <View style={styles.valBox}>
            <Text style={styles.valText}>{proc.value || "NO"}</Text>
          </View>
        </View>
      ))}

      {/* 2px Section Divider */}
      <View style={styles.divider2px} />
    </View>
  );
};

