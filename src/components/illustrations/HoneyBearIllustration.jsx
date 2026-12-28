import React from 'react';
import Svg, { Path, Circle, Ellipse, G } from 'react-native-svg';

/**
 * Custom SVG illustration of a friendly bear enjoying raw honey from a jar.
 * Matches HoneyChain's warm brown, honey gold, and sage green palette.
 */
export function HoneyBearIllustration({ size = 240, style }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 240 240" fill="none" style={style}>
      {/* Soft warm honey glow behind the bear */}
      <Circle cx="122" cy="126" r="92" fill="#FFF1C5" opacity="0.7" />

      <G stroke="#493D32" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
        {/* Bear ears */}
        <Circle cx="68" cy="56" r="16" fill="#C97A36" />
        <Circle cx="68" cy="56" r="8" fill="#F6C87A" strokeWidth="0" />
        <Circle cx="118" cy="52" r="16" fill="#C97A36" />
        <Circle cx="118" cy="52" r="8" fill="#F6C87A" strokeWidth="0" />

        {/* Bear body */}
        <Path
          d="M54 196 C44 166, 50 120, 74 102 C92 88, 126 92, 136 120 C144 146, 138 182, 126 198 Z"
          fill="#D4843E"
        />

        {/* Bear head */}
        <Circle cx="94" cy="84" r="36" fill="#D4843E" />

        {/* Muzzle */}
        <Ellipse cx="114" cy="92" rx="18" ry="14" fill="#F9D99A" />
        {/* Nose */}
        <Ellipse cx="124" cy="87" rx="6" ry="4.5" fill="#493D32" />
        {/* Happy closed eye */}
        <Path d="M88 74 C91 79, 98 79, 101 74" stroke="#493D32" strokeWidth="3" fill="none" />
        {/* Smile */}
        <Path d="M108 97 C113 102, 120 101, 123 96" stroke="#493D32" strokeWidth="2.8" fill="none" />

        {/* Bear leg */}
        <Ellipse cx="96" cy="186" rx="22" ry="15" fill="#C97A36" />

        {/* Honey Jar */}
        <Path
          d="M138 134 C132 146, 130 176, 138 194 C144 202, 192 202, 198 194 C206 176, 204 146, 198 134 Z"
          fill="#DF8E45"
        />
        {/* Sage green jar band */}
        <Path
          d="M134 156 C154 162, 182 162, 202 156 L201 174 C182 180, 154 180, 135 174 Z"
          fill="#879779"
          stroke="none"
        />
        {/* Jar rim */}
        <Ellipse cx="168" cy="134" rx="30" ry="8" fill="#B86B2B" />

        {/* Dripping golden honey from mouth/paw into jar */}
        <Path
          d="M119 98 C126 112, 146 116, 156 134 C162 144, 154 152, 162 164 C167 171, 174 168, 174 158 C174 148, 184 148, 185 158 C186 164, 192 164, 193 154 C194 142, 184 132, 168 132 C152 132, 144 114, 128 98 Z"
          fill="#F5AC19"
          stroke="#C58C2B"
          strokeWidth="2.2"
        />

        {/* Bear paw dipping into honey */}
        <Ellipse cx="128" cy="138" rx="17" ry="11" fill="#D4843E" />
      </G>
    </Svg>
  );
}

export default HoneyBearIllustration;
