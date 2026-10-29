//pdfprocessrouting.jsx

import React from 'react';
import { View, Text } from '@react-pdf/renderer';
import { styles } from './PDFStyles';

export const PDFProcessRouting = ({ title, colors, special, finishing }) => {
  const cmykMap = { C: '#00AEEF', M: '#EE1897', Y: '#FFF200', K: '#202020' };

  const hasData = (colors && colors.length > 0) || (special && special !== "None") || (finishing?.coating && finishing.coating !== "None") || (finishing?.lam && finishing.lam !== "None") || (finishing?.foil && finishing.foil !== "None") || (finishing?.spotUv && finishing.spotUv !== "NO");

  if (!hasData) return null;

  return (
    <View style={{ backgroundColor: '#ffffff' }}>
      {/* Section Header */}
      <View style={styles.sectionHeaderBox}>
        <Text style={styles.sectionHeaderText}>{title}</Text>
      </View>

      {/* Printing */}
      <View style={styles.rowDashed}>
        <View style={styles.labelBox56}>
          <Text style={styles.labelText}>Printing</Text>
        </View>
        <View style={styles.valBox}>
          <View style={styles.cmykContainer}>
            {colors && colors.map((color, idx) => {
              const labelUpper = (color.label || "").toUpperCase();
              const bgCol = cmykMap[labelUpper] || color.color || '#202020';

              if (labelUpper.length > 1) {
                return (
                  <View key={idx} style={[styles.cmykBadge, { backgroundColor: bgCol }]}>
                    <Text style={styles.cmykCircleText}>{labelUpper}</Text>
                  </View>
                );
              }

              return (
                <View key={idx} style={[styles.cmykCircle, { backgroundColor: bgCol }]}>
                  <Text style={styles.cmykCircleText}>{labelUpper}</Text>
                </View>
              );
            })}
          </View>
          {special && special !== "None" && (
            <Text style={[styles.valText, { width: '100%', marginTop: 2 }]}>
              + {special}
            </Text>
          )}
        </View>
      </View>

      {/* Coating */}
      {finishing?.coating && finishing.coating !== "None" && (
        <View style={styles.rowDashed}>
          <View style={styles.labelBox82}>
            <Text style={styles.labelText}>Coating</Text>
          </View>
          <View style={styles.valBox}>
            <Text style={styles.valText}>{finishing.coating}</Text>
          </View>
        </View>
      )}

      {/* Lamination */}
      {finishing?.lam && finishing.lam !== "None" && (
        <View style={styles.rowDashed}>
          <View style={styles.labelBox82}>
            <Text style={styles.labelText}>Lamination</Text>
          </View>
          <View style={styles.valBox}>
            <Text style={styles.valText}>{finishing.lam}</Text>
          </View>
        </View>
      )}

      {/* Foil Stamping */}
      {finishing?.foil && finishing.foil !== "None" && (
        <View style={finishing?.spotUv ? styles.rowDashed : styles.rowSolid}>
          <View style={styles.labelBox82}>
            <Text style={styles.labelText}>Foil Stamping</Text>
          </View>
          <View style={styles.valBox}>
            <Text style={styles.valText}>{finishing.foil}</Text>
          </View>
        </View>
      )}

      {/* Spot UV */}
      {finishing?.spotUv && finishing.spotUv !== "NO" && (
        <View style={styles.rowSolid}>
          <View style={styles.labelBox82}>
            <Text style={styles.labelText}>Spot UV</Text>
          </View>
          <View style={styles.valBox}>
            <Text style={styles.valText}>{finishing.spotUv}</Text>
          </View>
        </View>
      )}

      {/* 2px Section Divider */}
      <View style={styles.divider2px} />
    </View>
  );
};
